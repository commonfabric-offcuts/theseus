from __future__ import annotations

"""The CLI's shallow readback of shapes from the returned cover."""

import math
import re

from .topic_preview import opening


COVER_FIRST = ("The cover is the live interface. Keep its Now and Next rows and waits current. "
               "Use the Record for asks, material changes, and evidence. Put status tables on the cover.")

_HEADING = re.compile(r"^ {0,3}#{1,6}[ \t]+(.*)$")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_HTML_LANG = re.compile(r"^html(?![\w.+-])", re.ASCII)
_ITEM = re.compile(r"^[ \t]*(?:[-+*]|[0-9]{1,9}[.)])[ \t]+(.*)$")
_TASK = re.compile(r"^\[([ xX])\][ \t]+")
_RULE = re.compile(r"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$")
_QUOTE = re.compile(r"^ {0,3}>")
_BOX = re.compile(r"^[ \t]*[─-╿]")
_DASHES = re.compile(r":?-+:?")
_BAR_HEADING = re.compile(r"[ \t]+\{bars\}$")
_BAR_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_BAR_READING = re.compile("(" + _BAR_NUMBER.pattern + r")(?:\s+(.+)|(%))?")
_BAR_UNIT = re.compile(r"\(([^()]+)\)$")
_STEP_SLOTS = ("Now", "Next")
_SENTENCE_BREAK = re.compile(r"""[.!?]["'”’»›)\]}]*(?=\s|$)""")
_TLDR_CHARS = 160

# Match the renderer's ECMAScript whitespace in cells, including pasted U+FEFF.
_TABLE_WHITESPACE = (" \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004"
                     "\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029"
                     "\u202f\u205f\u3000\ufeff")


def _fence_runs(line, fence):
    return (run for run in re.finditer(r"`+|~+", line)
            if run[0][0] == fence[0] and len(run[0]) >= len(fence))


def _fence_end(line, fence):
    # A paired inline span on a code line does not end the surrounding fence.
    inline = 0
    end = len(line.rstrip(" \t"))
    for run in _fence_runs(line, fence):
        width = len(run[0])
        if run.end() == end:
            return -1 if inline == width else run.start()
        if not inline:
            inline = width
        elif inline == width:
            inline = 0
    return -1


def _fence_open(line, following):
    """Return a fence marker, an empty string for one-line code, or None."""
    marker = _FENCE.match(line)
    if not marker:
        return None
    opening, rest = marker.groups()
    run = next(_fence_runs(rest, opening), None)
    if run and run.end() == len(rest.rstrip(" \t")):
        return ""
    if opening[0] == "`" and "`" in rest:
        end = _fence_end(following, opening)
        if run or (not re.search(r"https?://", rest, re.IGNORECASE) and (end < 0 or following[:end].strip())):
            return None
    return opening


def stands_markdown(text):
    """Return the Markdown fragments rendered around special fences in Stands."""
    source = text.split("\n")
    fragments = []
    fence = None
    at = start = 0
    info = ""
    has_chart = False
    for index, line in enumerate(source):
        if fence:
            if _fence_end(line, fence) < 0:
                continue
            chart = info == "theseus-chart"
            html = _HTML_LANG.match(info) and not re.search(r"https?://", info)
            if chart or html:
                fragments.append("\n".join(source[at:start]))
                at = index + 1
                has_chart |= chart
            fence = None
            continue
        following = source[index + 1] if index + 1 < len(source) else ""
        fence = _fence_open(line, following)
        if fence:
            start = index
            info = line.lstrip(" ")[len(fence):].strip(_TABLE_WHITESPACE).lower()
    if has_chart:
        fragments.append("\n".join(source[at:]))
        return fragments
    # An HTML fence by itself leaves the surrounding fragments literal.
    return () if fragments else (text,)


def _heading_labels(words, *, keep_fold_marker=False):
    words = words.rstrip(" \t")
    stem = words.rstrip("#")
    if not stem or stem.endswith((" ", "\t")):
        words = stem.rstrip(" \t")
    marker = _BAR_HEADING.search(words)
    if marker:
        return words, words[:marker.start()].lower()
    if keep_fold_marker:
        return words, None
    unfolded = words.removesuffix("{folded}")
    label = unfolded.rstrip(" \t") if unfolded.endswith((" ", "\t")) else words
    return label, None


def _cells(line):
    """Use the page's outer and escaped pipe rules for a table row."""
    text = line.strip(_TABLE_WHITESPACE).removeprefix("|")
    if text.endswith("|") and not text.endswith("\\|"):
        text = text[:-1]
    return [cell.replace("\\|", "|").strip(_TABLE_WHITESPACE) for cell in re.split(r"(?<!\\)\|", text)]


def _delimiter(line):
    return bool(line and "-" in line and all(_DASHES.fullmatch(cell) for cell in _cells(line)))


def _loose_row(line):
    if line and "|" in line and not _delimiter(line):
        return _cells(line)
    return []


def _table_at(lines, index):
    """Return the end, header and numbered rows of a table starting here."""
    line = lines[index]
    if "|" not in line or index + 1 == len(lines):
        return None
    header = _cells(line)
    width = len(header)
    following = lines[index + 1]
    if _delimiter(following) and len(_cells(following)) == width:
        end = index + 2
        rows = []
        while end < len(lines) and "|" in lines[end]:
            rows.append((end + 1, _cells(lines[end])))
            end += 1
        return end, header, rows
    if width < 3 or _ITEM.match(line) or _QUOTE.match(line) or _delimiter(line):
        return None

    rows = []
    end = index
    while end + 1 < len(lines):
        next_row = end + 1
        if not lines[next_row].strip(_TABLE_WHITESPACE):
            next_row += 1
        cells = _loose_row(lines[next_row]) if next_row < len(lines) else []
        if len(cells) != width:
            break
        rows.append((next_row + 1, cells))
        end = next_row
    return (end + 1, header, rows) if rows else None


def _list_continuation(line):
    return (bool(line.strip()) and line[0] in " \t" and
            not _QUOTE.match(line) and not _RULE.fullmatch(line))


def _sections(field, text, *, keep_fold_marker=False):
    """Keep source line numbers and mask literal blocks while scanning headings."""
    label, bar_label, lines, tables = field, None, [], []
    fence, box, block_end = None, False, 0
    in_list = False
    source = text.split("\n")
    for number, line in enumerate(source, 1):
        if number <= block_end:
            continue
        if fence:
            if _fence_end(line, fence) >= 0:
                fence = None
            lines.append(None)
            continue
        if _BOX.match(line) and (box or number + 1 < len(source) and
                                 _BOX.match(source[number]) and _BOX.match(source[number + 1])):
            box = True
            in_list = False
            lines.append(None)
            continue
        box = False
        marker = _fence_open(line, source[number] if number < len(source) else "")
        if marker is not None:
            fence = marker or None
            in_list = False
            lines.append(None)
            continue
        head = _HEADING.match(line)
        if head:
            yield label, bar_label, lines, tables
            heading, bar_label = _heading_labels(head[1], keep_fold_marker=keep_fold_marker)
            label = heading or field
            lines, tables = [], []
            in_list = False
            continue
        item = _ITEM.match(line)
        if in_list and item:
            lines.append(line)
            continue
        table = _table_at(source, number - 1)
        if table is not None:
            in_list = False
            # A table owns its rows before they can become headings or fences.
            block_end, header, rows = table
            tables.append((header, rows))
        elif _QUOTE.match(line):
            in_list = False
            block_end = number
            while block_end < len(source) and _QUOTE.match(source[block_end]):
                block_end += 1
            lines.append(None)
        else:
            lines.append(line)
            in_list = bool(item and not _RULE.fullmatch(line)) or (in_list and _list_continuation(line))
    yield label, bar_label, lines, tables


def _checks(lines):
    """A section with a single task list, including indented continuation lines."""
    done = total = 0
    separated = False
    for line in lines:
        if line is None or _RULE.fullmatch(line):
            return None
        if not line.strip():
            separated = total > 0
            continue
        if separated:
            return None
        item = _ITEM.match(line)
        if item:
            task = _TASK.match(item[1])
            if not task:
                return None
            done += task[1] != " "
            total += 1
        elif not total or not _list_continuation(line):
            return None
    return f"checks, {done} of {total}" if total else None


def _bar_table(header, rows, *, allow_units=False):
    """Match the renderer's two-cell rows with finite decimal values."""
    if len(header) != 2 or not rows:
        return False
    column_unit = _BAR_UNIT.search(header[1]) if allow_units else None
    unit = column_unit[1].strip() if column_unit else ""
    for _, row in rows:
        if len(row) != 2 or not row[0]:
            return False
        if allow_units:
            reading = _BAR_READING.fullmatch(row[1])
            if reading is None or not math.isfinite(float(reading[1])):
                return False
            suffix = reading[2] or reading[3]
            if suffix and unit and suffix != unit:
                return False
            unit = unit or suffix
        elif not _BAR_NUMBER.fullmatch(row[1]) or not math.isfinite(float(row[1])):
            return False
    return True


def _row_choice_count(header, rows):
    if "Do" not in header or header[0] == "Slot":
        return 0
    column = header.index("Do")
    count = 0
    for _, row in rows:
        if column < len(row):
            labels = re.split(r"\s+/\s+", row[column])
            count += len(labels) >= 2 and all(labels) and len(set(labels)) == len(labels)
    return count


def _cover_tables(field, text):
    for _, _, _, tables in _sections(field, text):
        yield from tables


def _step_rows(text):
    for header, rows in _cover_tables("How", text):
        if len(header) >= 2 and header[0] == "Slot":
            matched = {row[0].title(): (line, row[1]) for line, row in rows
                       if len(row) == len(header) and row[0].title() in _STEP_SLOTS}
            if matched:
                yield rows[-1][0], len(header), matched


def has_cover_steps(text):
    return next(_step_rows(text), None) is not None


def cover_step_words(cover):
    sections = {section["key"]: section["text"] for section in cover.get("sections", ())}
    fields = (sections.pop("how", ""), cover.get("stands") or "", *sections.values())
    words = {}
    for field in fields:
        for _, _, rows in _step_rows(field):
            for slot, (_, value) in rows.items():
                if value:
                    words.setdefault(slot.lower(), value)
    return words


def write_cover_steps(text, now, next_step):
    """Update a Now/Next strip while retaining the surrounding Markdown."""
    supplied = {slot: value.strip() for slot, value in zip(_STEP_SLOTS, (now, next_step))
                if value is not None}
    if any(not value or "\n" in value or "\r" in value for value in supplied.values()):
        raise ValueError("Write Now and Next as one nonempty line each")

    def words(slot):
        return supplied[slot].replace("|", r"\|")

    def row(slot, width):
        return f"| {slot} | {words(slot)} |" + " |" * (width - 2)

    strips = list(_step_rows(text))
    if len(strips) > 1:
        raise ValueError("How has more than one Now/Next strip. Edit it explicitly with --how.")
    if not strips:
        strip = ["| Slot | Work |", "| --- | --- |"]
        strip.extend(row(slot, 2) for slot in supplied)
        return "\n\n".join(part for part in (text.rstrip(), "\n".join(strip)) if part)

    end, width, existing = strips[0]
    lines = text.split("\n")
    for slot in supplied:
        if slot in existing:
            index = existing[slot][0] - 1
            cells = re.split(r"(?<!\\)\|", lines[index])
            work = 1 if cells[0].strip(_TABLE_WHITESPACE) else 2
            cells[work] = f" {words(slot)} "
            lines[index] = "|".join(cells)
    if "Next" in supplied and "Next" not in existing:
        lines.insert(end, row("Next", width))
    if "Now" in supplied and "Now" not in existing:
        lines.insert(existing["Next"][0] - 1, row("Now", width))
    return "\n".join(lines)


def cover_next_step(cover):
    """Return the source, words and wait recipient for Course and the CLI."""
    if not cover:
        return None, None, None
    wait = next((wait for wait in cover["waiting"] if not wait.get("met")), None)
    if wait and wait["text"]:
        return "wait", wait["text"], wait.get("actor_id") or cover.get("owner")
    steps = cover_step_words(cover)
    for slot in ("next", "now"):
        if steps.get(slot):
            return slot, steps[slot], None
    return None, None, None


def cover_next_words(cover):
    return cover_next_step(cover)[1]


def cover_heading_warning(cover, *, stands_written=False):
    """Warn about the lead in the returned snapshot, including partial writes."""
    cover = cover or {}
    stands = cover.get("stands") or ""
    if not stands.strip():
        if not any(section["key"] == "settled" for section in cover.get("sections", ())):
            return "TLDR_MISSING: add --stands: one sentence the reader needs first"
    elif stands_written:
        first_line = stands.split("\n", 1)[0]
        if _HEADING.match(first_line) or _ITEM.match(first_line) or first_line.startswith("|"):
            stands = first_line
        else:
            stands = stands.split("\n\n", 1)[0]
        if _QUOTE.match(first_line):
            stands = re.sub(r"^ {0,3}(?:>[ \t]?)+", "", stands, flags=re.MULTILINE)
        text, _ = opening(stands, limit=len(stands))
        ending = _SENTENCE_BREAK.search(text)
        if (ending.end() if ending else len(text)) > _TLDR_CHARS:
            return "TLDR_LONG: keep the first sentence of --stands to 160 characters"
    return None


def cover_echo(cover, viewer):
    """Describe one committed CLI cover snapshot without looking anything up."""
    if cover is None:
        return
    fields = [("stands", cover["stands"] or "")]
    fields.extend((section["key"], section["text"]) for section in cover.get("sections", ()))
    has_now = False
    has_ask = any(wait.get("ask_id") and wait.get("actor_id") == viewer for wait in cover["waiting"])
    for field, text in fields:
        for label, bar_label, lines, tables in _sections(field, text):
            if not tables:
                checks = _checks(lines)
                if checks:
                    yield f"  {label}: {checks}"
            for header, rows in tables:
                if bar_label and _bar_table(header, rows):
                    yield f"  {bar_label}: bars, {len(rows)}"
                    bar_label = None
                elif header[0] == "Slot":
                    slots = " · ".join(row[0] for _, row in rows if row[0])
                    has_now |= any(len(row) >= 2 and row[0].lower() == "now" and row[1]
                                   for _, row in rows)
                    yield f"  {label}: strip" + (f", {slots}" if slots else "")
                elif "Step" in header and "State" in header:
                    step, state = header.index("Step"), header.index("State")
                    current = next((row[step] for _, row in rows
                                    if len(row) > max(step, state) and row[state] == "now" and row[step]), "")
                    has_now |= bool(current)
                    count = len(rows)
                    at = f", at {current}" if current else ""
                    yield f"  {label}: track, {count} {'step' if count == 1 else 'steps'}{at}"
                elif has_ask:
                    count = _row_choice_count(header, rows)
                    if count:
                        yield f"  {label}: row choices, {count} {'row' if count == 1 else 'rows'}"
                for line_number, row in rows:
                    if len(row) != len(header):
                        cells = "1 cell" if len(row) == 1 else f"{len(row)} cells"
                        yield f"  warning: {label} line {line_number} has {cells}, header has {len(header)}"
    for item in cover.get("items", ()):
        yield f"  item {item['number']} · {item['title']} · {item['state']}"
    if not (cover["waiting"] or cover["payload"] or has_now):
        yield "  warning: no next step (no wait, payload or now)"
