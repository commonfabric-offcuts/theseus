from __future__ import annotations

"""Saved card targets in the same Markdown that the Notebook opens."""

import json
import re

from .topic_preview import TABLE_WHITESPACE as _WEB_SPACE


_HEADING = re.compile(r' {0,3}#{2,6}(?:[ \t]+.*?)?[ \t]*$')
_FENCE = re.compile(r' {0,3}(`{3,}|~{3,})(.*)$')
_DETAIL = re.compile(r'\s*<!-- theseus-card: (\{.*\}) -->\s*$')
# Match card-details.mjs exactly for pin previews. Python's \s drops U+FEFF
# and adds control characters such as U+0085. Search has its own grammar.
_PIN_SPACE = '[' + re.escape(_WEB_SPACE.replace('\n', '')) + ']*'
_PIN_START = re.compile(_PIN_SPACE + r'<!-- theseus-card: ')
_PIN_DETAIL = re.compile(_PIN_SPACE + r'<!-- theseus-card: (\{[^\r\n\u2028\u2029]*\}) -->' + _PIN_SPACE)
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


def _fence_after(line, following, fence, *, web=False):
    if fence:
        return None if _fence_end(line, fence) >= 0 else fence
    # Web's fence opener cannot cross an embedded ECMAScript line terminator.
    if web and re.search(r'[\r\u2028\u2029]', line):
        return None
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
        if closing < 0 or following[:closing].strip(_WEB_SPACE if web else None):
            return None
    return fence


def _saved_id(line, pattern=_DETAIL):
    marker = pattern.fullmatch(line)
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


def pin_excerpt(body, limit):
    """Keep a bounded prefix of writing, even when a saved identity is longer."""
    if '<!-- theseus-card: ' not in body:
        return body[:limit]
    visible, fence, at, kept = '', None, 0, 0
    # A marker may own up to four preceding separator characters (two CRLFs).
    while at < len(body) and len(visible) + at - kept < limit + 4:
        end = body.find('\n', at)
        stop = len(body) if end < 0 else end + 1
        # Once this line fills the excerpt, only a potential hidden marker
        # can change it. Avoid copying an arbitrarily long line of writing.
        if len(visible) + stop - kept >= limit + 4 and (fence or not _PIN_START.match(body, at)):
            break
        raw = body[at:stop]
        line = raw.removesuffix('\n').removesuffix('\r')
        # Only a backtick opener can need the following line to decide its fence.
        following = ''
        if not fence and line.lstrip(' ').startswith('```') and '`' in line.lstrip(' ').lstrip('`'):
            next_end = body.find('\n', stop)
            following = body[stop:None if next_end < 0 else next_end].removesuffix('\r')
        before, fence = fence, _fence_after(line, following, fence, web=True)
        if not before and not fence and _saved_id(line, _PIN_DETAIL):
            # Use source positions, as in web/card-details.mjs detailRanges.
            start, end = at, stop
            if body[max(0, at - 4):at] == '\r\n\r\n':
                start -= 4
            elif body[max(0, at - 2):at] == '\n\n':
                start -= 2
            if start != at and raw.endswith('\n'):
                end = at + len(line)
            if start == 0:
                if body.startswith('\r\n', end):
                    end += 2
                elif body.startswith('\n', end):
                    end += 1
            visible += body[kept:start]
            kept = end
        at = stop
    return visible[:limit] + body[kept:kept + max(0, limit - len(visible))]


def searchable_cards(body, expired):
    """Project current Notebook writing and its saved cards, without hidden markers."""
    lines = body.split('\n')
    visible, cards = [], []
    card, identity, fence = None, None, None
    for index, raw in enumerate(lines):
        if index % 128 == 0 and expired():
            return None
        line = raw.removesuffix('\r')
        following = lines[index + 1].removesuffix('\r') if index + 1 < len(lines) else ''
        before, fence = fence, _fence_after(line, following, fence)
        if before is None and fence is None:
            if _HEADING.fullmatch(line):
                if identity:
                    cards.append((identity, '\n'.join(card)))
                card, identity = [], None
            elif '<!-- theseus-card: ' in line:
                saved = _saved_id(line)
                if saved:
                    if card is not None and identity is None:
                        identity = saved
                    continue
        visible.append(raw)
        if card is not None:
            card.append(raw)
    if identity:
        cards.append((identity, '\n'.join(card)))
    return '\n'.join(visible), cards
