from __future__ import annotations

import re
from collections import Counter, defaultdict

from .invite import name_key
from .wiki_views import parse_chart_value


LONG_VALUE = 120
OPENING_LINE_LIMIT = 160
MONTH = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?"
    r"|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
)
DAY = r"(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?"
DATE = re.compile(
    rf"\b(?:\d{{4}}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])"
    rf"|{MONTH}\s+{DAY}(?:,?\s+\d{{4}})?|{DAY}\s+{MONTH}(?:\s+\d{{4}})?)\b",
    re.IGNORECASE,
)
NUMBER = r"[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?"
UNIT = (
    r"%|kg|g|mg|km|cm|mm|m²|m³|mi|lb|lbs|oz|ft|mph|kWh|"
    r"dollars?|euros?|pounds?|met(?:er|re)s?|lit(?:er|re)s?|gallons?|acres?"
)
AMOUNT = re.compile(rf"[$€£¥]\s*{NUMBER}|\b{NUMBER}\s*(?:{UNIT})(?!\w)", re.IGNORECASE)
UNCONFIRMED = re.compile(r"\b(?:not\s+(?:yet\s+)?confirmed|unconfirmed)\b", re.IGNORECASE)
FINDINGS = {
    "long_values": "Long values",
    "dates_in_prose": "Dates in prose",
    "amounts_in_prose": "Amounts in prose",
    "fields_used_once": "Fields used once",
    "unconfirmed_in_words": "Unconfirmed in words",
    "opening_questions_without_short_answer": "Opening questions without a short answer",
    "subjects_named_for_wiki": "Subjects named for the Wiki",
    "subjects_with_conflicting_status": "Subjects with conflicting Status values",
}


def _key(text):
    return name_key(" ".join(text.split()))


def page_quality_counts(facts, wiki, questions):
    counts = dict.fromkeys(FINDINGS, 0)
    fields, named_for_wiki, statuses = Counter(), set(), defaultdict(set)
    learns = wiki["purpose"] == "learns"
    wiki_name = _key(wiki["name"]) if learns else None
    for fact in facts:
        if fact["kind"] == "question":
            continue
        value, words = fact["value"], fact["words"]
        displayed = (words if value is None else value).strip()
        counts["long_values"] += value is not None and len(displayed) > LONG_VALUE
        date_in_prose = DATE.search(displayed) and not DATE.fullmatch(displayed)
        counts["dates_in_prose"] += bool(fact["date_ms"] is None and date_in_prose)
        without_dates = DATE.sub("", displayed)
        counts["amounts_in_prose"] += bool(AMOUNT.search(without_dates) and parse_chart_value(displayed) is None)
        counts["unconfirmed_in_words"] += bool(
            not fact.get("unchecked") and (UNCONFIRMED.search(words) or UNCONFIRMED.search(displayed))
        )
        field = _key(fact["field"] or "")
        if field:
            fields[field] += 1
        if learns:
            subject = _key(fact["subject"])
            if subject == wiki_name:
                named_for_wiki.add(subject)
            if field == "status" and fact["validation_status"] != "disputed":
                status = _key(displayed)
                if status:
                    statuses[subject].add(status)

    if not learns:
        counts["fields_used_once"] = sum(count == 1 for count in fields.values())
        for key in ("opening_questions_without_short_answer", "subjects_named_for_wiki", "subjects_with_conflicting_status"):
            del counts[key]
        return counts
    counts["subjects_named_for_wiki"] = len(named_for_wiki)
    counts["subjects_with_conflicting_status"] = sum(len(values) > 1 for values in statuses.values())
    if questions is None:
        del counts["opening_questions_without_short_answer"]
        return counts
    for question in questions:
        answer = question["answer"]
        if answer is not None and answer["state"] == "current":
            first_line = answer["words"].replace("\r", "\n").partition("\n")[0]
            if first_line.strip() and len(first_line) <= OPENING_LINE_LIMIT:
                continue
        counts["opening_questions_without_short_answer"] += 1
    return counts
