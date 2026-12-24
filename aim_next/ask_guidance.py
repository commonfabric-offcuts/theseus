from __future__ import annotations

"""Publication rules and wording for agent Asks to people."""

import re

from .contract import Refusal
from .query_links import _line_targets
from .reply_intent import _authored_parts, mask_code_spans

QUESTION_IN_TELL = "QUESTION_IN_TELL"
CHOICES_NEEDED = "CHOICES_NEEDED"
REFUSAL_PREFIX = "agent_ask.refusal:"
COUNTED_REFUSALS = frozenset((QUESTION_IN_TELL, CHOICES_NEEDED))
_QUERY = re.compile(r"(?<![\w?])/?\?[A-Za-z][\w.-]*=[^\s<>\"'`]*")
_ANGLED_URL = re.compile(r"<[A-Za-z][A-Za-z0-9+.-]*:[^<>\s]+>")


ASK_A_PERSON = (
    "When you need an answer from a person, ask one question and give two to four choices "
    "and a default, or use --go-ahead for permission. They can always press Other… and write their own. "
    "A Tell to a person cannot ask a question. A new Ask needs choices or Go ahead."
)

NO_CHOICES_OR_DEFAULT = "No choices or default were supplied; waiting for your response."
NO_CHOICES = "No choices were supplied; waiting for your response."


def open_answer_reason(value):
    return (isinstance(value, str) and 0 < len(value) <= 300 and bool(value.strip())
            and value.strip() not in (NO_CHOICES_OR_DEFAULT, NO_CHOICES))


def question_in_prose(body):
    if "?" not in body:
        return False
    for paragraph in _authored_parts(body, include_code=False):
        if "?" not in paragraph:
            continue
        prose = mask_code_spans(paragraph)
        # Mask destinations, not their visible labels. Bare URL punctuation
        # outside the link span still belongs to the surrounding sentence.
        spans = [(start, end) for start, end, _ in _line_targets(paragraph)]
        spans.extend((match.start(), match.start() + len(match[0].rstrip("?!")))
                     for match in _QUERY.finditer(paragraph))
        spans.extend(match.span() for match in _ANGLED_URL.finditer(paragraph))
        scanned = 0
        for start, end in sorted(spans):
            if "?" in prose[scanned:start]:
                return True
            scanned = max(scanned, end)
        if "?" in prose[scanned:]:
            return True
    return False


def check_tell_question(store, db, author, recipients, body):
    if ("?" in body and any(who != author and store._actor_kind(db, who) == "human" for who in recipients)
            and question_in_prose(body)):
        raise Refusal(QUESTION_IN_TELL, "This Tell to a person asks a question. Use --asks PERSON with --option choices "
                      "and --default, or --go-ahead for permission. No words were published.")


def missing_choices():
    return Refusal(CHOICES_NEEDED, "An Ask to a person needs --option choices and --default, "
                   "or --go-ahead for permission. They can press Other… and write their own answer. Nothing was sent.")
