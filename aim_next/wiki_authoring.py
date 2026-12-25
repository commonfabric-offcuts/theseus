from __future__ import annotations

import re
from argparse import ArgumentTypeError
from datetime import date, datetime


EPOCH = date(1970, 1, 1)
DAY_MS = 86_400_000


GUIDE = """File durable information in an outcome Wiki

For a course date, tool setting, decision or other fact worth finding later,
run wiki list OUTCOME first. Check across topics even if wiki mine is empty.
It only shows your keeper assignments. Never leave durable information
only in a loose Notebook note.

One clear fit, even in another topic? Use it without a routing question.
Check wiki show WIKI and wiki contents WIKI. Follow the recording mode
below. File direct changes in the Wiki's topic. For offers, use the source
message's topic in the same outcome.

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

Reply in one line. Say "Added to <Wiki> › <Page>" only after page show PAGE
confirms the fact and source. If it is still proposed, say
"Offered to <Wiki> › <Page>". Link [Page](?topic=TOPIC&wiki=WIKI&page=PAGE)
using the Wiki's owning topic. For a proposed new page without an ID, link
[Wiki](?topic=TOPIC&wiki=WIKI) and point to Proposed until the person records it.

Make a Wiki from the person's request

Run wiki show WIKI and read the recording mode and the Wiki's instructions.
Recording: the keeper records directly
  File sourced facts with page new (if needed), know add and fact place.
  This includes facts the owner stated or asked you to file. Cite their
  message and any source needed to support the claim.
  Record open questions directly with know add TOPIC --kind question and fact place
  unless the page or the offer requires approval.
  For several pages use wiki build WIKI FILE|- with a UTF-8 JSON file or stdin.
  Give a source message ID in source and an array of pages with name, kind,
  description, notes and sections. A section has a name and may have a view,
  facts and tasks. Each entry needs subject and words. Dates take YYYY-MM-DD
  or YYYY-MM-DDTHH:MM without a zone. Set one to true for a single value.
  A fact can link to a question with "answers": "QUESTION_ID".
  Views are set before facts. Repeating a file keeps matching entries.
  Check each page and the Wiki totals. Split by page above 12 pages,
  300 facts and tasks combined or 256 KiB.
  When you report completion, add --wiki-done WIKI to reply or post.
  Core counts the pages, facts and pending proposals when you send.
  The link is visible to readers with Wiki access. With no pages, nothing is sent.
Recording: ask first
  Ask before recording is on. Use know propose even for facts the owner
  supplied. Also use it for a shared page that asks first or an offer
  requiring review, such as an open question.

know propose WIKI TOPIC --message MESSAGE --subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON

  For --message, use the public message's topic in this outcome as TOPIC.
  For a new page replace --page PAGE with --new-page NAME --page-kind KIND.
  Only offer an open question with --question when approval is needed.
  Use --answers QUESTION for an answer or --task for a task.
  A Learns Wiki's research agent proposes Frontier questions without
  placement flags. Ask the person to rename or remove existing material.

Check the returned state after know propose. If it is proposed, leave Record
to the person. Check wiki proposed WIKI for outstanding offers. Never label
a plain Ask choice "Recorded" for a fact still in Proposed. Verify any current fact
and its source with page show PAGE before saying it was recorded.

1. Check wiki list OUTCOME for an existing fit. Create in the request's topic.
   When a person who manages the topic asks you to make a Wiki, use:
   wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE
   Name their actual request. If they only reacted, ask for a short written
   reply. Use learns for ongoing research. Set --keeper AGENT when requested.
   A manager creating a Wiki directly can omit --asked-in. Verify creation
   before recording any facts. On WIKI_NOT_ASKED, use the manager Ask above.
   Only a person can turn on Ask before recording in Wiki settings.
   While it is off, record sourced facts directly.
   For a Learns Wiki that allows direct recording, save the starting questions:
   know questions WIKI --question QUESTION
   If it asks first, ask the person to save the starting questions. Core
   tells another named keeper to start once those questions are on Home.
2. Check Contents first. When direct recording is allowed, create a page
   only if needed, then check Contents again.
   wiki contents WIKI
   page new --wiki WIKI --name NAME --kind KIND
   Use a short kind such as Bicycle. Use page kinds WORKSPACE to see
   kinds already in use.
3. For direct recording, use the Wiki's topic and the message that supplies
   the fact. Add one claim at a time. Use the returned fact ID and revision
   to place it on the page.
   know add TOPIC --subject SUBJECT --sources '[{"kind":"message","ref":"MESSAGE"}]' WORDS
   fact place FACT --page PAGE --section SECTION --field FIELD --value VALUE --expected REVISION
   page show PAGE
   For an open question, use the question as WORDS and omit the value:
   know add TOPIC --kind question --subject SUBJECT --sources JSON WORDS
   fact place FACT --page PAGE --section SECTION --field FIELD --expected REVISION
   page show PAGE
   An added fact is unfiled until placed. If placement fails, check the page
   and reuse the fact ID. Use About for key facts. Use a short value such as
   --field Year --value '1990?' for the page and its tables. Repeat field
   labels such as Status, Cost, or Opens. Keep the person's categories,
   such as have, sold, and want. Attribute estimates with --unchecked
   "Owner's estimate" and use --date YYYY-MM-DD only for a known date.
   For a known time on fact place or task add, use --date YYYY-MM-DDTHH:MM.
   Give the 24-hour clock time at the place without seconds or a zone.
   Midnight reads back as the day alone.
4. Put work on the page for the thing it belongs to, in a section such
   as Someday.
   task add PAGE --section Someday --subject SUBJECT --sources JSON WORDS
   Use --from NAME when the person says who can provide something. Use
   know propose --task for work that needs approval.

File existing Notebook material

Read the source with note read ITEM. Find the page in wiki contents WIKI.
For direct recording, cite the Notebook entry in place of the message.
know add TOPIC --subject SUBJECT --sources '[{"kind":"page","ref":"ITEM"}]' WORDS
Place and verify each fact as in step 3. Keep the original entry.
For approval, quote a unique exact passage from the saved entry.
know propose WIKI TOPIC --note ITEM --quote QUOTE --subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON
The offer links to that revision. Check its state as above.

Choose a view for the facts already on a page

page view PAGE --section Milestones --kind timeline
page view PAGE --section Supplies --kind checklist
page view PAGE --section Costs --kind table --rows records --column Price
page view PAGE --section Quotes --kind chart --field Price --expected-unit "$"
Read a section setting with page view PAGE --section SECTION. Use --expected
REVISION to change it. Add --wiki WIKI when you want to read the rows.

For a Wiki that learns a subject

1. Run know research WIKI to read Home. Follow More for later questions.
   Use each open question's ID.
2. Write each answer and its supporting facts in plain English for the reader.
   Put the one-sentence answer on the first line, details below.
   Keep that line within 160 characters. For direct recording, use
   know add TOPIC --subject SUBJECT --sources JSON --answers QUESTION WORDS
   File the returned revision with fact place, or give a fact in wiki build
   the field "answers": "QUESTION_ID".
   When Ask before recording is on, use know propose.
   Include --answers QUESTION in the offer and leave Record to the person.
3. Run wiki check PAGE on Home to check every opening answer.
4. Run wiki ran WIKI to record the run even if some questions remain open.
   Report any gaps. Include --wiki-done WIKI when replying about completion.

Organize supporting facts

1. Use one subject per thing, such as a place, product, or rule.
   On a concept page, file each claim in Evidence with `--field Strength --value Strong`, or Moderate or Early.
2. Use short values under the same labels. Keep explanations in the fact's words.
3. Use the statuses open, being built, proposed, planned, and closed.
4. Use a date when known. For a known event without a date, use Opens with
   the value "No date yet".
5. Keep disagreeing sources as two sourced facts and mark the disagreement.
6. Put the comment instructions in a fact in the section where they belong.
   fact place FACT --page PAGE --section SECTION --field "You can" --date YYYY-MM-DD --expected REVISION
   Use the fact's words for the details. Leave out --date when you first
   place an undated fact. In a Wiki that asks before recording, use know propose
   with the same field, date and a readable source.

Facts for the front page go on Home.

Describe what you made in the person's ordinary words. To show the Wiki
with your reply, add --subject wiki:WIKI to aim-next reply."""


def iso_day(value):
    # UTC calendar fields carry the event's wall clock, independent of the host zone.
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2})?", value):
        try:
            when = datetime.fromisoformat(value)
        except ValueError:
            pass
        else:
            if when.date() >= EPOCH:
                return (when.date() - EPOCH).days * DAY_MS + (when.hour * 60 + when.minute) * 60_000
    raise ArgumentTypeError("Use --date YYYY-MM-DD or YYYY-MM-DDTHH:MM on or after 1970-01-01 "
                            "with a 24-hour clock and no seconds, time zone or offset.")


def shown_day(value):
    if value is None:
        return "Undated"
    ordinal = EPOCH.toordinal() + value // DAY_MS
    # Raw Core writes can contain dates beyond the range of a calendar day.
    if ordinal > date.max.toordinal():
        return f"{value} ms since epoch"
    day = date.fromordinal(ordinal).isoformat()
    clock = value % DAY_MS
    if not clock:
        return day
    hour, minute = divmod(clock // 60_000, 60)
    return f"{day} {hour:02d}:{minute:02d}"
