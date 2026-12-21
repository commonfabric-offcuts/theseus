from __future__ import annotations

from argparse import ArgumentTypeError
from datetime import date


EPOCH = date(1970, 1, 1)
DAY_MS = 86_400_000


GUIDE = """File durable information in an outcome Wiki

For a course date, tool setting, decision or other fact worth finding later,
run wiki list OUTCOME first. Check across topics even if wiki mine is empty.
It only shows your keeper assignments. Never leave durable information
only in a loose Notebook note.

One clear fit, even in another topic? Use it without a routing question.
Check wiki show WIKI and wiki contents WIKI. For direct recording, add and
place the sourced fact as below. For Ask before recording, use the original
message's topic in this command.
know propose WIKI TOPIC --message MESSAGE --subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON
Replace --page PAGE with --new-page NAME --page-kind KIND if needed.
Verify with wiki proposed WIKI.

No fit? Name a Keeps Wiki for the subject. Cite the person's message in
its original topic.
wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE
Verify creation and file the facts. On WIKI_NOT_ASKED, send a human topic manager
one Ask there with "Start a wiki: <NAME>" and "Keep as a note" (default).
If they choose to start it, use their public answer message for --asked-in,
then file the facts citing the original message.

Two equally good fits? Ask once. Quote the one or two sentences you would file
above "Add to <Wiki A>", "Add to <Wiki B>" and "Keep as a note" (default).
On a Wiki choice, file there and edit your reply with the result. Respect a
note choice. Silence never authorizes a write.

After checking, reply in one line with "Added to <Wiki> › <Page>" or
"Offered to <Wiki> › <Page>". Link [Page](?topic=TOPIC&wiki=WIKI&page=PAGE)
using the Wiki's owning topic. For a proposed new page without an ID, link
[Wiki](?topic=TOPIC&wiki=WIKI) and point to Proposed until the person records it.

Make a Wiki from the person's request

Run wiki show WIKI before recording. If it says Ask before recording,
offer the change as above. The person records the offer. Use --question for an open
question, --answers QUESTION for an answer, or --task for a task. Ask the
person to rename or remove an existing page or fact. The direct recording
steps below apply to Wikis that allow it.

1. Check wiki list OUTCOME for an existing fit. Create in the request's topic.
   When a person who manages the topic asks you to make a Wiki, use:
   wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE
   Name their actual request. If they only reacted, ask for a short written
   reply. Use learns for ongoing research. Set --keeper AGENT and
   --approve-first at creation when requested. A manager creating a Wiki
   directly can omit --asked-in. Verify creation before recording any
   facts. On WIKI_NOT_ASKED, use the manager Ask above.
   For a Learns Wiki that allows direct recording, save the starting questions:
   know questions WIKI --question QUESTION
   If it asks first, ask the person to save the starting questions. Core
   tells another named keeper to start once those questions are on Home.
2. When direct recording is allowed, give each thing its own page and check Contents.
   page new --wiki WIKI --name NAME --kind KIND
   wiki contents WIKI
   Use a short kind such as Bicycle. Use page kinds WORKSPACE to see
   kinds already in use.
3. Put one claim in each fact, and give it a short value. The page and its
   tables show the value under the field, such as Year: 1990?. The sentence
   shows in the text. Repeat field labels such as Status, Cost, or Opens. Use
   the person's categories, such as have, sold, and want. Put key facts in
   the section About.
   know add TOPIC --subject SUBJECT --sources '[{"kind":"message","ref":"MESSAGE"}]' WORDS
   fact place FACT --page PAGE --section About --field Year --value '1990?' --expected REVISION
   Use the Wiki's owning topic for know add. Cite the original message in
   the facts it supplied. Keep guesses attributed
   and use --unchecked "Owner's estimate" or another reason. Use --date
   YYYY-MM-DD for a known date. Offer what nobody knows yet as an open
   question with know propose --question.
4. Put work on the page for the thing it belongs to, in a section such
   as Someday.
   task add PAGE --section Someday --subject SUBJECT --sources JSON WORDS
   Use --from NAME when the person says who can provide something. Use
   know propose --task for work that needs approval.

File existing Notebook material

Read the source with note read ITEM. Read the destination in wiki contents WIKI.
Use --new-page on the offer for a page the person still needs to create.
Offer one claim at a time, citing a unique exact passage from the source.
know propose WIKI TOPIC --note ITEM --quote QUOTE --subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON
The offer links to the saved Notebook revision. Verify it with wiki proposed
WIKI. Check the current facts with page show PAGE.

Choose a view for the facts already on a page

page view PAGE --section Milestones --kind timeline
page view PAGE --section Supplies --kind checklist
page view PAGE --section Costs --kind table --rows records --column Price
page view PAGE --section Quotes --kind chart --field Price --expected-unit "$"
Read a section setting with page view PAGE --section SECTION. Use --expected
REVISION to change it. Add --wiki WIKI when you want to read the rows.

For a Wiki that learns a subject

1. Answer each opening question first and keep it current.
   Put the one-sentence answer on the first line, details below.
   Keep that line within 160 characters. Run wiki check PAGE on Home to check every opening answer.
2. Use one subject per thing, such as a place, product, or rule.
   On a concept page, file each claim in Evidence with `--field Strength --value Strong`, or Moderate or Early.
3. Use short values under the same labels. Keep explanations in the fact's words.
4. Use the statuses open, being built, proposed, planned, and closed.
5. Use a date when known. For a known event without a date, use Opens with
   the value "No date yet".
6. Keep disagreeing sources as two sourced facts and mark the disagreement.
7. Put the comment instructions in a fact in the section where they belong.
   fact place FACT --page PAGE --section SECTION --field "You can" --date YYYY-MM-DD --expected REVISION
   Use the fact's words for the details. Leave out --date when you first
   place an undated fact. In a Wiki that asks before recording, use know propose
   with the same field, date and a readable source.

Facts for the front page go on Home.

Describe what you made in the person's ordinary words. To show the Wiki
with your reply, add --subject wiki:WIKI to aim-next reply."""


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
