from __future__ import annotations

"""The send-time advisory for an agent's own long message."""

import json
import re

from .addressing import leading_mention_end

BODY_LIMIT = 500
LEAD_LIMIT = 160
MISSING = "TLDR_MISSING"
GUIDANCE = ("When your own message exceeds 500 characters, lead with one bold sentence of at most 160 "
            "characters ending in sentence punctuation. Leading @mentions can come first. "
            "Core's quote is outside the count. The send warns if the lead is missing. "
            "Use --no-tldr REASON for an exception.")
HEALTH_KEY = "agent_tldr.missing"
SENTENCE_END = re.compile(r"""[.!?…。？！]["'’”)\]]*$""")
SENTENCE_BREAK = re.compile(r"""(?:[.!?…]+["'’”)\]]*\s+(?=\S)|[。？！](?=\s*\S))""")
# Before a capital, retain the last dot of an initialism as a possible
# sentence boundary. The ambiguous cases receive an advisory.
ABBREVIATION = re.compile(
    r"\b(?:(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sr|Jr|St|e\.g|i\.e|vs)\.|No\.(?=\s+\d)"
    r"|(?P<initialism>(?:[A-Za-z]\.){2,}|etc\.))"
)


def _mask_abbreviation(match):
    plain = match[0].replace(".", "")
    following = match.string[match.end():].lstrip()[:1]
    if match.lastgroup == "initialism" and (following.isupper() or following.istitle()):
        return plain + "."
    return plain


def lead_end(body):
    """Offset just after a valid opening bold run, including leading names."""
    start = leading_mention_end(body)
    if not body.startswith("**", start):
        return None
    text_start = start + 2
    close = body.find("**", text_start, text_start + LEAD_LIMIT + 2)
    if close == -1 or close == text_start:
        return None
    lead = body[text_start:close]
    end = close + 2
    stop = SENTENCE_END.search(lead)
    if (lead[0].isspace() or lead[0] == "*" or len(lead.splitlines()) != 1
            or stop is None or (end < len(body) and not body[end].isspace())):
        return None
    prior = ABBREVIATION.sub(_mask_abbreviation, lead[:stop.start()])
    return None if SENTENCE_BREAK.search(prior) else end


def publication(db, actor, operation, body, reason, sent_ms):
    if isinstance(reason, str) and reason.strip():
        return {"no_tldr": reason.strip()}
    if len(body) <= BODY_LIMIT or lead_end(body) is not None:
        return {}
    # The warning's own operation receipt carries the details. Health reads
    # one aggregate row, independent of message and operation history.
    db.execute("INSERT INTO metadata(key,value) VALUES (?,json_object('count',1,'last_ms',?)) "
               "ON CONFLICT(key) DO UPDATE SET value=json_object("
               "'count',json_extract(value,'$.count')+1,'last_ms',max(json_extract(value,'$.last_ms'),?))",
               (HEALTH_KEY, sent_ms, sent_ms))
    return {"warnings": [{"code": MISSING, "actor_id": actor, "operation_id": operation, "length": len(body)}]}


def receipt_fields(publication):
    """Carry the send advisory through a command that also does other work."""
    return {key: publication[key] for key in ("warnings", "no_tldr") if key in publication}


def health(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (HEALTH_KEY,)).fetchone()
    return json.loads(row[0]) if row else {"count": 0, "last_ms": None}
