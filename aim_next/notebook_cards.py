from __future__ import annotations

"""Saved card targets in the same Markdown that the Notebook opens."""

import json
import re


_HEADING = re.compile(r' {0,3}#{2,6}(?:[ \t]+.*?)?[ \t]*$')
_FENCE = re.compile(r' {0,3}(`{3,}|~{3,})(.*)$')
_DETAIL = re.compile(r'\s*<!-- theseus-card: (\{.*\}) -->\s*$')
_CARD_ID = re.compile(r'c-[0-9a-f]{32}')
_COLORS = {'green', 'blue', 'indigo', 'violet', 'rose', 'peach', 'cyan', 'olive'}


def _runs(line, fence, start=0):
    marker, length = fence
    return re.finditer(re.escape(marker) + '{' + str(length) + ',}', line[start:])


def _fence_end(line, fence):
    inline = 0
    for run in _runs(line, fence):
        size = len(run[0])
        if not line[run.end():].strip(' \t'):
            if inline != size:
                return run.start()
            break
        if not inline:
            inline = size
        elif inline == size:
            inline = 0
    return -1


def _fence_after(line, following, fence):
    if fence:
        return None if _fence_end(line, fence) >= 0 else fence
    opening = _FENCE.fullmatch(line)
    if not opening:
        return None
    marks, info = opening.groups()
    fence = marks[0], len(marks)
    run = next(_runs(info, fence), None)
    if run and (not info[run.end():].strip(' \t') or marks[0] == '`'):
        return None
    if marks[0] == '`' and '`' in info and not re.search(r'https?://', info, re.I):
        closing = _fence_end(following, fence)
        if closing < 0 or following[:closing].strip():
            return None
    return fence


def _saved_id(line):
    marker = _DETAIL.fullmatch(line)
    if marker is None:
        return None
    try:
        value = json.loads(marker[1])
    except (ValueError, RecursionError):
        return None
    if not isinstance(value, dict) or value.keys() != {'id', 'aliases', 'color'}:
        return None
    identity, aliases, color = (value[key] for key in ('id', 'aliases', 'color'))
    if not isinstance(aliases, list) or color is not None and (
            not isinstance(color, str) or color not in _COLORS):
        return None
    identities = ([identity] if identity is not None else []) + aliases
    if (not identities or any(not isinstance(key, str) or not _CARD_ID.fullmatch(key) for key in identities)
            or len(set(identities)) != len(identities)):
        return None
    return identities[0]


def matching_card(body, offset):
    """Find the saved target for an exact Unicode match position in a current page."""
    if not 0 <= offset < len(body):
        return None
    lines = body.split('\n')
    current, identity, fence, start = None, None, None, 0
    for index, raw in enumerate(lines):
        line = raw.removesuffix('\r')
        following = lines[index + 1].removesuffix('\r') if index + 1 < len(lines) else ''
        before, fence = fence, _fence_after(line, following, fence)
        if before is None and fence is None:
            if _HEADING.fullmatch(line):
                if start > offset:
                    break
                current, identity = start, None
            elif current is not None and identity is None and '<!-- theseus-card: ' in line:
                identity = _saved_id(line)
        if current is not None and identity and start + len(raw) >= offset:
            return identity
        start += len(raw) + 1
    return identity if current is not None else None
