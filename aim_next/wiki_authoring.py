from __future__ import annotations

from argparse import ArgumentTypeError
from collections import Counter
from datetime import date
import re


SHORT_VALUE_LIMIT = 40
EPOCH = date(1970, 1, 1)
DAY_MS = 86_400_000
MONTH_NAME = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|"
    r"Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
)
DAY_NUMBER = r"\d{1,2}(?:st|nd|rd|th)?"
DATE_IN_WORDS = re.compile(
    rf"\b(?:\d{{4}}-\d{{2}}(?:-\d{{2}})?|\d{{1,2}}/\d{{1,2}}/\d{{2,4}}|"
    rf"{DAY_NUMBER} {MONTH_NAME}\.? \d{{4}}|"
    rf"{MONTH_NAME}\.? (?:{DAY_NUMBER}(?:,? \d{{4}})?|\d{{4}}))\b", re.IGNORECASE,
)
AMOUNT_IN_WORDS = re.compile(r"(?<![\w./])[$€£¥]?[+-]?\d+(?:[,.]\d+)*(?:%|\b)(?![\w/-])")
UNCERTAINTY_IN_WORDS = re.compile(
    r"\b(?:not (?:yet )?(?:checked|confirmed|validated|verified)|unconfirmed|unverified|unchecked)\b",
    re.IGNORECASE,
)

GUIDE = """Build a Wiki page with facts people can check

• Put dated events in a Timeline. Set the date with --date YYYY-MM-DD.
• Put like things in Table rows. Use a subject for each row and repeat the same fields.
• Put things to get in a Checklist. A task's --from can name anyone.
• Write one claim per fact and keep its value short enough for a cell (up to 40 characters).
• Keep the source with the claim. Use the unchecked note for uncertainty.
• Give charts a field, dated values and a consistent unit.

On a Wiki, use wiki contents WIKI to find a page. To start a new one, offer
its first fact with --new-page NAME --page-kind KIND in place of --page PAGE.
A person records the offer. Then use the resulting page ID.

know add TOPIC --subject "Kickoff" --sources '[{"kind":"message","ref":"MESSAGE"}]' "The team began work."
fact place FACT --expected REV --page PAGE --section Milestones --field Event --value "Kickoff" --date 2027-01-15
page view PAGE --section Milestones --kind timeline
know propose WIKI TOPIC --message MESSAGE --subject "Review" --words "The team reviewed progress." --page PAGE --section Milestones --field Event --value Review --date 2027-02-12 --why "Project record"
task add PAGE --section Supplies --subject Sample --from "Casey Lane" "Get the sample."
page view PAGE --section Supplies --kind checklist
page view PAGE --section Costs --kind table --rows records --column Price
wiki check PAGE"""


def iso_day(value):
    try:
        day = date.fromisoformat(value)
        if day.isoformat() == value and day >= EPOCH:
            return (day - EPOCH).days * DAY_MS
    except ValueError:
        pass
    raise ArgumentTypeError("Use a calendar date in YYYY-MM-DD format on or after 1970-01-01")


def shown_day(value):
    if value is None:
        return "Undated"
    ordinal = EPOCH.toordinal() + value // DAY_MS
    # Raw Core writes can contain dates beyond the range of a calendar day.
    return date.fromordinal(ordinal).isoformat() if ordinal <= date.max.toordinal() else f"{value} ms since epoch"


class WikiCheck:
    def __init__(self):
        self.fields = Counter()
        self.counts = dict(long_values=0, dates_in_words=0, amounts_in_words=0,
                           single_use_fields=0, uncertainty_in_words=0)

    def see(self, fact):
        words = fact["words"]
        value = fact["value"] or ""
        if fact["field"] and fact["kind"] != "question":
            self.fields[fact["section"] or "About", fact["field"]] += 1
        self.counts["long_values"] += len(value) > SHORT_VALUE_LIMIT
        self.counts["dates_in_words"] += fact["date_ms"] is None and bool(DATE_IN_WORDS.search(words))
        self.counts["amounts_in_words"] += not AMOUNT_IN_WORDS.search(DATE_IN_WORDS.sub("", value)) and bool(
            AMOUNT_IN_WORDS.search(DATE_IN_WORDS.sub("", words))
        )
        self.counts["uncertainty_in_words"] += (
            fact["validation_status"] == "unchecked" and not fact["has_unchecked_note"]
            and bool(UNCERTAINTY_IN_WORDS.search(words))
        )

    def result(self):
        return dict(self.counts, single_use_fields=sum(count == 1 for count in self.fields.values()))
