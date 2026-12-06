from __future__ import annotations

"""Intent of a person's named reply when they leave the composer on its default."""

import re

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
MENTIONS = re.compile(r"^(?:@[a-z0-9_.-]+[ ,:;]+)+")
# Recognize paired inline emphasis without discarding unmatched or escaped marks.
# Keep the same recognition in web/whisper-choice.mjs.
STAR_EMPHASIS = re.compile(r"(?<![\\*])(\*{1,3})([^\s*](?:[^*]*?[^\s\\*])?)\1(?!\*)")
UNDERSCORE_EMPHASIS = re.compile(r"(?<![a-z0-9\\_])(_{1,3})([^\s_](?:[^_]*?[^\s\\_])?)\1(?![a-z0-9_])")
ASK_WORDS = re.compile(
    r"\?|\bplease\b|\b(?:can|could|would|will|do|did|have|are) you\b|\bi (?:want|need|wonder)\b|"
    r"(?:^|[.!]\s+)(?:what|why|how|which|where|when|who|is|are|do|did|add|build|change|check|choose|explain|find|fix|get|give|"
    r"make|move|open|put|read|remove|run|send|show|take|tell|try|use|verify|write)\b"
)


def reply_intent(body, attachments=()):
    """Return Tell, Ask, or None when the words leave intent unclear."""
    words = " ".join(line.strip() for line in body.splitlines() if not line.lstrip().startswith(">"))
    words = MENTIONS.sub("", " ".join(words.lower().split()))
    words = UNDERSCORE_EMPHASIS.sub(r"\2", STAR_EMPHASIS.sub(r"\2", words))
    if ASK_WORDS.search(words):
        return "ask"
    if not attachments and ACK_WORDS.fullmatch(words):
        return "tell"
    return None


def receipt_key(message_id, actor):
    return ACKNOWLEDGEMENT + message_id + ":" + actor
