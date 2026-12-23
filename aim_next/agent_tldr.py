from __future__ import annotations

"""The send-time advisory for an agent's own long message."""

import json
import re

from .addressing import leading_mention_end

BODY_LIMIT = 500
LEAD_LIMIT = 160
MISSING = "TLDR_MISSING"
AMBIGUOUS = "TLDR_AMBIGUOUS"
GUIDANCE = (
    "Default to Brief for people (600 authored characters, about 100 words). "
    "After any @mentions, open with one bold sentence stating your judgment and why it matters (maximum 25 words). "
    "Exclude Core's quote, leading @mentions, Markdown link URLs and attachments. "
    "Link to the dossier cover or a note for details. "
    "Detailed is opt-in (1,500 characters). Use the strictest recipient preference. "
    "Where supported, --long REASON allows unavoidable inline detail once. Health tracks its use.\n"
    "For Detailed and agent-only messages over 500 characters, lead with one bold sentence "
    "of at most 160 characters ending in punctuation. Missing leads trigger warnings. "
    "Use --no-tldr REASON to omit the lead."
)
HEALTH_KEY = "agent_tldr.missing"
SENTENCE_END = re.compile(r"""[.!?…。？！]["'’”)\]]*$""")
SENTENCE_BREAK = re.compile(r"""(?:[.!?…]+["'’”)\]]*\s+(?=\S)|[。？！](?=\s*\S))""")
ABBREVIATION = re.compile(
    r"\b(?:(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sr|Jr|St|e\.g|i\.e|vs)\.|No\.(?=\s+\d)"
    r"|(?P<initialism>(?:[A-Za-z]\.){2,}|etc\.))"
)
SENTENCE_PRONOUN = re.compile(r"(?:I|It|He|She|We|They|You|This|These|Those)\b")
HEADLINE_QUOTES = re.compile(r"""(?<=[.!?…。？！])["'’”»›)\]}）】」』》〉]+|(?<=\s)["'‘“«‹「『《〈]+""")
TIME_CONTINUATION = re.compile(
    r"(?<=\b[AaPp]\.[Mm]\.)\s+(?:UTC|GMT|PT|PST|PDT|ET|EST|EDT|"
    r"Pacific|Eastern|Central|Mountain|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|"
    r"January|February|March|April|May|June|July|August|September|October|November|December)\b"
)


def _mask_abbreviation(match, *, include_ambiguous=False):
    plain = match[0].replace(".", "")
    if match.lastgroup != "initialism":
        return plain
    following = match.string[match.end():].lstrip()
    capital = following[:1].isupper() or following[:1].istitle()
    if SENTENCE_PRONOUN.match(following) or (include_ambiguous and capital):
        return plain + "."
    return plain


def headline_has_sentence_break(text):
    """Check a whole headline, which can end without a final stop or inside quotes."""
    # Look past quotes on either side of a boundary to find the next word.
    # A final cluster of stops and quotes is not another sentence.
    text = HEADLINE_QUOTES.sub("", text).rstrip().rstrip("。？！.!?…")

    def mask(match):
        # In a headline, a capital after a time can start a sentence. Keep
        # calendar and zone qualifiers such as "5 p.m. Friday" together.
        time = match[0].lower() in ("a.m.", "p.m.")
        boundary = time and not TIME_CONTINUATION.match(text, match.end())
        return _mask_abbreviation(match, include_ambiguous=boundary)

    return SENTENCE_BREAK.search(ABBREVIATION.sub(mask, text)) is not None


def _lead(body):
    start = leading_mention_end(body)
    if not body.startswith("**", start):
        return None, MISSING
    text_start = start + 2
    close = body.find("**", text_start, text_start + LEAD_LIMIT + 2)
    if close == -1 or close == text_start:
        return None, MISSING
    lead = body[text_start:close]
    end = close + 2
    stop = SENTENCE_END.search(lead)
    if (lead[0].isspace() or lead[0] == "*" or len(lead.splitlines()) != 1
            or stop is None or (end < len(body) and not body[end].isspace())):
        return None, MISSING
    prior = lead[:stop.start()]
    if SENTENCE_BREAK.search(ABBREVIATION.sub(_mask_abbreviation, prior)):
        return None, MISSING
    # A capital after an initialism can start another sentence or continue a
    # name. Keep the bold lead available to callers and report the ambiguity.
    possible = ABBREVIATION.sub(lambda match: _mask_abbreviation(match, include_ambiguous=True), prior)
    return end, AMBIGUOUS if SENTENCE_BREAK.search(possible) else None


def lead_end(body):
    """Offset just after the opening bold lead, including leading names."""
    return _lead(body)[0]


def publication(db, actor, operation, body, reason, sent_ms):
    if isinstance(reason, str) and reason.strip():
        return {"no_tldr": reason.strip()}
    if len(body) <= BODY_LIMIT:
        return {}
    _, warning = _lead(body)
    if warning is None:
        return {}
    if warning == MISSING:
        # Health reads one aggregate row, independent of the operation history.
        db.execute("INSERT INTO metadata(key,value) VALUES (?,json_object('count',1,'last_ms',?)) "
                   "ON CONFLICT(key) DO UPDATE SET value=json_object("
                   "'count',json_extract(value,'$.count')+1,'last_ms',max(json_extract(value,'$.last_ms'),?))",
                   (HEALTH_KEY, sent_ms, sent_ms))
    return {"warnings": [{"code": warning, "actor_id": actor, "operation_id": operation, "length": len(body)}]}


def receipt_fields(publication):
    """Carry the send advisory through a command that also does other work."""
    return {key: publication[key] for key in ("warnings", "no_tldr") if key in publication}


def health(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (HEALTH_KEY,)).fetchone()
    return json.loads(row[0]) if row else {"count": 0, "last_ms": None}
