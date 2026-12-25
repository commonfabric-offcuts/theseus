from __future__ import annotations

"""Intent of a person's named reply when they leave the composer on its default."""

import re
from dataclasses import dataclass
from unicodedata import category

DEFAULT_REPLY = "reply_default"
ACKNOWLEDGEMENT = "reply_acknowledgement.v1:"
AMBIGUOUS = "reply_ambiguous.v1:"

# Keep the acknowledgement expression in step with web/whisper-choice.mjs.
ACK_WORDS = re.compile(
    r"(?:thank(?:s| you)(?: (?:very much|so much|a lot|again|for (?:the (?:update|help|explanation)|checking|looking into (?:this|that))))?|"
    r"(?:this|that) (?:is|was) (?:(?:very|really|super) )?helpful|"
    r"(?:(?:ah|oh)[,! ]+)?that['’]s (?:probably |prob )?it|"
    r"i think (?:this|that) is (?:already )?resolved(?: below)?|"
    r"got it|that makes sense|sounds good|i see|i agree|agreed|ok(?:ay)?|understood|👍|🙏|🙌)[.! ]*"
)
_BACKTICKS = re.compile(r"`+")
MENTIONS = re.compile(r"^(?:@[a-z0-9_.-]+[ ,:;]+)+")
# An escape or a code span owns its contents before emphasis can read them.
INLINE_RUNS = re.compile(r"(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|\\[\\`*_]|\*+|_+")
FENCE_OPEN = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
FENCE_RUNS = re.compile(r"`+|~+")
QUOTE = re.compile(r"^ {0,3}>")
# Unicode Zs and the Markdown line whitespace, also used by the composer.
WORD_SPACE = re.compile(r"[\t\n\f\r \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+")
ASK_WORDS = re.compile(
    r"\?|\bplease\b|\b(?:can|could|would|will|do|did|have|are) you\b|\bi (?:want|need|wonder)\b|"
    r"(?:^|[.!]\s+)(?:what|why|how|which|where|when|who|is|are|do|did|add|build|change|check|choose|explain|find|fix|get|give|"
    r"make|move|open|put|read|remove|run|send|show|take|tell|try|use|verify|write)\b"
)


@dataclass
class _EmphasisOpener:
    start: int
    end: int
    marker: str
    length: int
    can_close: bool


def _without_emphasis(text):
    """Remove paired inline emphasis marks in one paragraph, keeping literal marks."""
    if "*" not in text and "_" not in text:
        return text
    openers, floors, removed = [], {}, set()
    for match in INLINE_RUNS.finditer(text):
        marker = match[0][0]
        if marker not in "*_":
            continue
        start, end = match.span()
        length = end - start
        before, after = text[start - 1] if start else " ", text[end:end + 1] or " "
        before_punct, after_punct = category(before)[0] in "PS", category(after)[0] in "PS"
        left = not after.isspace() and (not after_punct or before.isspace() or before_punct)
        right = not before.isspace() and (not before_punct or after.isspace() or after_punct)
        can_open = left and (marker == "*" or not right or before_punct)
        can_close = right and (marker == "*" or not left or after_punct)
        kind = marker, can_open, length % 3
        while can_close and start < end:
            floor = floors.get(kind, -1)
            paired = False
            for index in range(len(openers) - 1, -1, -1):
                opener = openers[index]
                if opener.start <= floor:
                    break
                if opener.marker != marker:
                    continue
                # A run that may open and close pairs under the Markdown rule of three.
                if ((opener.can_close or can_open) and (opener.length + length) % 3 == 0
                        and (opener.length % 3 or length % 3)):
                    continue
                width = 2 if opener.end - opener.start >= 2 and end - start >= 2 else 1
                removed.update(range(opener.end - width, opener.end))
                removed.update(range(start, start + width))
                opener.end -= width
                start += width
                del openers[index + 1:]
                if opener.end == opener.start:
                    openers.pop()
                paired = True
                break
            if not paired:
                floors[kind] = openers[-1].start if openers else -1
                break
        if can_open and start < end:
            openers.append(_EmphasisOpener(start, end, marker, length, can_close))
    return "".join(char for at, char in enumerate(text) if at not in removed)


def _fence_end(line, fence):
    """Return the terminal fence position unless it belongs to an inline span."""
    inline_length = 0
    for match in FENCE_RUNS.finditer(line):
        run = match[0]
        if run[0] != fence[0] or len(run) < len(fence):
            continue
        if not line[match.end():].strip(" \t"):
            return match.start() if inline_length != len(run) else None
        if not inline_length:
            inline_length = len(run)
        elif inline_length == len(run):
            inline_length = 0
    return None


def _fence_open(line, following):
    """Read the fence's source boundaries as in web/fences.mjs."""
    opening = FENCE_OPEN.match(line)
    if not opening:
        return None, False
    marker, info = opening.groups()
    first = next((run for run in FENCE_RUNS.finditer(info)
                  if run[0].startswith(marker)), None)
    if first and not info[first.end():].strip(" \t"):
        return marker, True
    if marker[0] == "`" and "`" in info:
        if first:
            return None, False
        following_end = _fence_end(following, marker)
        immediately_closed = following_end is not None and not following[:following_end].strip()
        if not immediately_closed and not re.search(r"https?://", info, re.IGNORECASE):
            return None, False
    return marker, False


def _authored_parts(body, *, include_code=True):
    """Yield authored paragraphs without Markdown quotes, and optionally literal code."""
    paragraph, fence = [], None
    lines = body.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    for line, following in zip(lines, lines[1:] + [""]):
        opening, compact = _fence_open(line, following) if fence is None else (None, False)
        quoted = QUOTE.match(line)
        if fence is None and opening is None and not quoted and WORD_SPACE.sub("", line):
            paragraph.append(line)
            continue
        if paragraph:
            yield _without_emphasis(WORD_SPACE.sub(" ", "\n".join(paragraph)).strip(" "))
            paragraph.clear()
        if fence is not None:
            if include_code:
                yield line
            if _fence_end(line, fence) is not None:
                fence = None
        elif opening:
            if include_code:
                yield line
            if not compact:
                fence = opening
    if paragraph:
        yield _without_emphasis(WORD_SPACE.sub(" ", "\n".join(paragraph)).strip(" "))


def mask_code_spans(text):
    """Hide paired backtick spans without changing character positions."""
    next_end, paired = {}, {}
    for run in reversed(list(_BACKTICKS.finditer(text))):
        width = len(run[0])
        if width in next_end:
            paired[run.start()] = next_end[width]
        next_end[width] = run.end()
    parts, end = [], 0
    for start, stop in reversed(paired.items()):
        if start < end:
            continue
        before = start - 1
        while before >= 0 and text[before] == "\\":
            before -= 1
        if (start - before - 1) % 2:
            continue
        parts.extend((text[end:start], "\0" * (stop - start)))
        end = stop
    parts.append(text[end:])
    return "".join(parts)


def reply_words(body):
    """Use the same authored words for an answer and for an ordinary reply."""
    words = " ".join(_authored_parts(body))
    return MENTIONS.sub("", WORD_SPACE.sub(" ", words.lower()).strip(" "))


def reply_intent(body, attachments=()):
    return words_intent(reply_words(body), attachments)


def words_intent(words, attachments):
    """Return Tell, Ask, or None when the words leave intent unclear."""
    if ASK_WORDS.search(words):
        return "ask"
    if not attachments and ACK_WORDS.fullmatch(words):
        return "tell"
    return None


def receipt_key(message_id, actor):
    return ACKNOWLEDGEMENT + message_id + ":" + actor
