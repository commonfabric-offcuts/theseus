from __future__ import annotations

"""Resolve page @mentions against active participants and enabled outcome members.

The page applies the same rule in web/at-names.mjs. Direct message.post
keeps its explicit addressees, and old implicit whispers keep their
leading-name rule.
"""

import re

from .cover_echo import _fence_end, _fence_open

# The spaces both copies of the rule agree on (JavaScript's \s and Python's differ).
_SPACE = " \t\n\r\f\v "
_LEAD = re.compile("[" + _SPACE + "]*")
_WORD = re.compile(r"@([A-Za-z0-9_.\-]+)(?=[" + _SPACE + r",:;!?]|\Z)[" + _SPACE + r",:;]*")


def leading_mention_end(body):
    """Start of the words after any syntactic leading @mentions."""
    at = _LEAD.match(body).end()
    while True:
        mention = _WORD.match(body, at)
        if mention is None:
            return at
        at = mention.end()


def _name_index(members):
    by_id, by_name = {}, {}
    for actor_id, name in members:
        by_id.setdefault(actor_id.lower(), actor_id)
        if name:
            by_name.setdefault(name.lower(), set()).add(actor_id)
    return by_id, by_name


def _resolve(key, by_id, by_name):
    shared = by_name.get(key, ())
    return by_id.get(key) or (next(iter(shared)) if len(shared) == 1 else None)


def leading_names(body, members):
    """Resolve the initial run, stopping at the first unmatched @name."""
    by_id, by_name = _name_index(members)
    named, at = [], _LEAD.match(body).end()
    while True:
        word = _WORD.match(body, at)
        if word is None:
            return named
        key = word.group(1).rstrip(".").lower()
        member = _resolve(key, by_id, by_name)
        if member is None:
            return named
        if member not in named:
            named.append(member)
        at = word.end()


def topic_members(db, topic_id, writer, *, with_kind=False):
    """Who writing in the topic can be sent to by name: its active participants and the
    outcome's team, switched on, without the writer; (actor_id, name) pairs."""
    # Both sets are bounded (LIMITS topic_participants and workspace_members) and read by their keys.
    fields = "a.id,a.name,a.kind" if with_kind else "a.id,a.name"
    return [tuple(row) for row in db.execute(
        "SELECT " + fields + " FROM (SELECT actor_id FROM topic_participants WHERE topic_id=?1 AND active=1 UNION "
        "SELECT actor_id FROM workspace_members WHERE workspace_id=(SELECT workspace_id FROM topics WHERE id=?1)) p "
        "JOIN actors a ON a.id=p.actor_id WHERE a.enabled=1 AND a.id<>?2 ORDER BY a.id", (topic_id, writer))]


# Match the same Markdown and token boundaries as web/at-names.mjs.
_QUOTE = re.compile(r"^ {0,3}>")
_TICKS = re.compile(r"`+")
_PROSE_NAME = re.compile(r"(?<![\w.@/=\\-])@([A-Za-z0-9_.-]+)(?=[" + _SPACE + r",:;!?)\]}>*]|\Z)")
BROADCAST_NAMES = frozenset(("everyone", "all", "here"))


def _escaped(prose, at):
    before = at
    while before > 0 and prose[before - 1] == "\\":
        before -= 1
    return (at - before) % 2 == 1


def _outside_code(prose):
    runs = list(_TICKS.finditer(prose))
    next_run, closes_at = {}, {}
    for run in reversed(runs):
        length = len(run[0])
        closes_at[run.start()] = next_run.get(length)
        next_run[length] = run
    start = 0
    for run in runs:
        if run.start() < start or _escaped(prose, run.start()):
            continue
        close = closes_at[run.start()]
        if close is not None:
            yield prose[start:run.start()]
            start = close.end()
    yield prose[start:]


def _prose(body):
    fence, lines = None, []
    source = re.split(r"\r\n|[\r\n]", body)
    for index, line in enumerate(source):
        if fence is not None:
            if _fence_end(line, fence) >= 0:
                fence = None
            continue
        following = source[index + 1] if index + 1 < len(source) else ""
        marker = _fence_open(line, following)
        if marker is not None:
            fence = marker or None
        elif not _QUOTE.match(line) and line.strip(_SPACE):
            # Preserve multiline code spans while ignoring names inside a standalone URL.
            lines.append("" if re.fullmatch(r"https?://\S+", line, re.IGNORECASE) else line)
            continue
        if lines:
            yield from _outside_code("\n".join(lines))
            lines.clear()
    if lines:
        yield from _outside_code("\n".join(lines))


def prose_mention_tokens(body):
    """Extract bare names from authored prose, without resolving them."""
    for text in _prose(body):
        for match in _PROSE_NAME.finditer(text):
            yield match[1].rstrip(".")


def broadcasts(body):
    return "@" in body and any(token.lower() in BROADCAST_NAMES for token in prose_mention_tokens(body))


def prose_names(body, members, *, ignore_broadcast=False):
    """Resolve names in prose in order, omitting duplicates."""
    if "@" not in body:
        return []
    tokens = (token for token in prose_mention_tokens(body)
              if not ignore_broadcast or token.lower() not in BROADCAST_NAMES)
    return list(dict.fromkeys(resolve_mention_tokens(tokens, members).values()))


def resolve_mention_tokens(tokens, members):
    """Match names against a bounded roster, in the order they were written."""
    by_id, by_name = _name_index(members)
    return {token: member for token in tokens if (member := _resolve(token.lower(), by_id, by_name)) is not None}


def addressed(db, topic_id, writer, writing):
    """Keep the draft's explicit addressees and add the names its prose resolves."""
    recipients = writing.get("addressees", [])
    body = writing.get("body") or ""
    exclusions = writing.get("mention_exclusions", [])
    if writing.get("whisper") is True or "@" not in body:
        return recipients
    named = prose_names(body, topic_members(db, topic_id, writer), ignore_broadcast=True)
    return list(dict.fromkeys([*recipients, *(name for name in named if name not in exclusions)]))
