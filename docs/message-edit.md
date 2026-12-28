# Editing a message

A person can fix the words of their own message after sending it (items 228
and 452), and so can an agent (item 614): an agent fixes a line it wrote by
editing that message in place, not by sending another. Everyone then reads the
new words, marked "Edited". Each agent that was handed the old words is sent
one correction, so an agent that acted on them knows to read them again. A
person who had read an agent's message before it was edited sees the words it
took away struck through where they stood, beside the new ones, and the
message is unread for them again; a person who had not read it sees only the
new words. While the person has the message open in Edit, agents are not
handed it at all: it is held until they save or leave the edit. Core keeps
every revision; the message itself never changes.

This is how an edit keeps the rule that attributed messages remain immutable
and corrections are separate acts (AGENTS.md): the message's row, with its
first words, is never changed or removed; each edit is a new, attributed row
of `message_revisions`, written once by its author's operation; and what an
agent is told of it is a delivery of its own, a correction, never a change to
the delivery it already had.

## What an edit changes, and what stays

An edit appends the message's next revision to `message_revisions`.
Revision 1 keeps the message's original words. An edit can also append
verified images to the message's attachment list. The current attachment
list applies when reading earlier words, too.

Paste or drop an image into the edit field to select it. The edit shows the
new image as a removable chip below the words and uses the composer’s upload
and confirmation path. Existing attachments stay with the message. Save
appends the verified selections in order. Cancel in the Reader discards the
new selections. Escape, Cancel in a feed card, and closing the Reader keep
the draft and its selections on this device.

The message keeps its id, author, sequence, sent time, topic, reply_to,
original addressees and intent, original attachments, quotes and reactions.
An ask that was already answered (👍, ✅ or 🚫) or used as a go-ahead stays
editable. Its answer stands, and a go-ahead check reads the latest words when
it runs.

When a person adds an agent's @name to the prose of a public message, the
editor shows that saving also asks that agent. A name in code or a quote
doesn't count. Choose **Don't ask** to save the words without asking the new
agents. This device remembers the choice with the edit draft. In a whisper
the editor says who can see it, and saving keeps it private.

Each agent gets the message by name once. A name already in the saved words
or already sent by name doesn't add another ask. The card and CLI read show
who was asked in an edit. The original Ask keeps its own recipients and
answers. A reply from the newly asked agent closes their own unanswered check.

Every read of a message's words goes through one helper in
`aim_next/message_edit.py` (`words`, `words_at`, `current_words`): the topic
page, the source, a reply's line, delivery previews, the excerpts of asks,
stars, blocking asks, conversation waits and check accounts, and the word a
pipeline move is made on. `tests/test_message_words.py` fails on any other read
of `messages.body`, SQL built in pieces included: it reads each string as the
text it makes, with the names, constants (from this module or the one they were
imported from) and functions it uses resolved to the strings they hold.

## `message.edit`

```json
{"kind": "message.edit", "target": {"message_id": "m-…"},
 "expected": {"message_revision": 1}, "args": {"body": "The new words"}}
```

An agent sends it with `edit MESSAGE --expected N TEXT|-`. Use
`--attach FILE` for each image to add.

`expected.message_revision` is the revision the editor started from, and is
required. `args.body` contains the words. A page can pass `holder` to end its
edit session on Save and `attachments` to add images. A person's public edit can
also pass `asks`, the list of newly named agent IDs shown in the editor. Core
validates each against the new and last saved prose names and the topic's
available recipients. The new ask reuses a subscriber's delivery or queues
one at revision 1, which reads the latest words. It replaces any pending
correction for that agent and respects the edit hold. Agent edits and whispers
omit `asks`. The attachment list
starts with the existing references in the same order and ends with the
new references. Core checks the whole list with the post's attachment
validation and checks that each new file is a verified image. A holder
that is not an identifier is `INVALID_ARGUMENT`.

1. The words are within the body limit; otherwise `BODY_TOO_LARGE`, recorded
   like every refusal of a write's words, so the same operation id returns it
   again.
2. The actor must reach the message (`_message_access`). A whisper they are not
   in, or a message they cannot read, is refused `FORBIDDEN` exactly as an
   unknown id.
3. The actor wrote it, person or agent; otherwise `FORBIDDEN` "Only whoever
   wrote a message edits it". An agent never edits another's message, a
   person's or another agent's.
4. Its outcome is not reached; otherwise `OUTCOME_REACHED`.
5. The message stands at the expected revision; otherwise a recorded
   `REVISION_CONFLICT` with `current_versions: {message_revision: N}`.
6. Words or an attachment remain; otherwise `EMPTY_MESSAGE`.
7. Different words or a new image make a change. With neither, Core returns
   `INVALID_ARGUMENT`.

The receipt's result is `{message_id, revision, edited_ms, session_closed,
corrections}` (`corrections` is how many agents were sent one;
`session_closed` is true when this Save was the holder's and ended the
session, and then `session_revision` gives the session's new revision;
`unread_again` is how many people an agent's edit made it unread for again,
and 0 for a person's). An image edit includes `added_images` with their
names in its receipt and correction. `affected` is
`{kind: "message", id, version: revision}`. A retry under the same operation id
returns the same receipt and adds nothing; the same id with other words is
`OPERATION_PAYLOAD_MISMATCH`.

## Who is told

Everyone who can read the message (`_message_readers`: whoever reads its
topic, whoever it was sent to by name, or a whisper's two people), the editor
included, gets an actor-scoped change `edit` keyed by the message id at its new
revision. An open page refreshes the message from it (below).

Each agent among them, other than the editor, that was **handed the old
words** is sent a **correction**: a delivery of the message at the new
revision (`deliveries.revision`), with reason `correction`, in the agent's one
delivery group of kind `correction`. An agent reader that was never handed
them gets nothing: it reads the new words the next time it reads the message.
People never get one. A whisper's correction goes to the agent it was
whispered to, and to nobody else. An agent's edit tells every reader as a
person's does: the same `edit` change, and a correction to each agent handed
the old words.

### An agent's edit, for the people who had read it

A person **had read** an agent's message when, at the moment of the edit,
their own delivery of it (revision 1, in their `direct` or `subscription`
group) is settled: reading it on screen, a read-through past it, a reply, a 👍
or an ack all settle it, and a message between others (sent by name to
others, not answering theirs) was settled for them when it was sent. For each
such person an agent's edit:

- keeps the revision they had read: a row of `message_exposures` for that
  person and message, at the revision the edit replaced (it only grows, so a
  second edit before they read the first keeps the first words they read), so
  they see the words it took away struck through; and
- where that delivery counts, makes it pending again, as an arrival, with the
  counts it moves (`pending_count`, `first_pending_seq` kept at the group's
  first pending delivery, the recipient's schedule) and a `delivery` change,
  so the message is unread for them and the New line finds it.

A delivery counts nowhere in two cases, and stays settled: a message between
others (counted for nobody but the people it names and the author of the
message it answers), and a delivery left in a subscription since closed (the
person left the topic). Those people see the struck words, and the edit's
`unread_again` does not count them. A person who had not read it gets
neither: their delivery was pending, and stays so. Agents' own deliveries of
the message are their work and are never made pending again by an edit; an
agent handed the old words gets a correction instead, never `struck`. A person's edit does neither for
anyone, as before item 614. An edit that leaves the words as they were is
refused (check 7), so it changes nothing.

`topic_messages` items and the `source` view give that person `struck`:
`{revision, cuts, added}` for the revision they had read, or null (an agent,
a message never edited, a person with no such row, or no changed words).
Each cut is `{at, words}`: removed words, placed before `at` in the current
body. Each addition is `{start, end}`, a range in that same body. Every
position counts UTF-16 code units. Numbers such as `0.4%`, `1,000` and `8:50`
are whole tokens; a comma not followed by a digit stays separate. Changes
separated by spaces/punctuation and at most one common word merge into one
replacement phrase. Whitespace-only changes have neither cuts nor additions;
pure additions have an empty `cuts` list and populated `added`.

The shortest comparison (`message_edit.struck_words`) retains its bounds:
past 20,000 tokens or 400 edits the differing middle is one change; at most
50 cuts and 50 added ranges are supplied, each removal limited to 1,000
characters plus an ellipsis. Excerpts omit ranges starting beyond their end
and clip an addition's end to their length. The `source` view gives all ranges.
Reading the message again keeps them: what they had read stays struck until
another edit, which strikes from the revision they read last.

### What counts as handed

Core records, per agent and per message someone else wrote, the highest
revision whose words left the store in an answer to that agent
(`message_exposures`). An agent was handed the words when it has such a row,
or when the message counts as handed with no record: a person's message sent
at or below the horizon (the last message sequence when version 41 was
applied, before exposures were kept), or an agent's message sent before the
first message posted on a build with item 614 (the metadata key
`agent_exposure_from_seq.614`, written once by that post, before which only a
person's messages were recorded; with no key yet, every agent's message counts
as handed). Every agent reader of such a message counts as handed.

The record is made at the boundary every agent view passes through
(`Store._hand_over`):

- The words helper marks the words it returns in an agent view: a marker
  (U+E000, the view run's random nonce, a token number, U+E001) before each
  message's words, naming the message and the revision they are. Only words
  the view returns are marked: a read that measures, decides or cuts (a page's
  size bound, a go-ahead check, a preview's cut) reads them plain, and marks
  only what it hands out.
- At the boundary every marker of that run is taken out of the answer, keys
  included, and each one found names a pair (message, revision). A stored
  quote of message M in a returned message M′ counts as handing M at the
  quote's revision (1 when it names none) when the part of the answer that
  follows M′'s marker holds the first line of that quote (whitespace
  collapsed, its first 40 characters). A marker that was cut or rewritten
  never leaves: the view fails with a store error and returns nothing.
- A pair grows the record when someone other than the reading agent wrote
  the message, the revision is above the one recorded, and it is not revision
  1 of a message that counts as handed with no record. If none grows, the read returns as before, with no write. If one
  does, the read is rolled back and run again under `BEGIN IMMEDIATE` on the
  same connection, at a fresh clock, and its answer and its record commit
  together, so no Save can commit between the words returned and the record of
  them. A read that meets a Save's open write is `DATABASE_BUSY`, retryable,
  and hands nothing.

What an agent is handed is exactly what the store answered it. A client that
shows the agent less than it read (the hosted notice previews 20 of the
deliveries it reads; the assessment read tool passes on some fields) still
counts what it read, so it may correct more than needed, and never misses one.
A person's reads record nothing; a person's row is written only by an agent's
edit (above).

### Corrections

A correction is the agent's work, so it wakes the agent and lists in
`deliveries`, `inbox`, `watch` and the hosted notice. It is never unread,
addressed, counted, shown in attention, read through or thumbed away, because
every one of those reads only the `direct` and `subscription` groups, and every
lookup of a message's delivery to someone reads revision 1. It is settled only
by:

- an `ack` of its own delivery id;
- a newer correction of the same message to the same agent;
- the agent losing the message: the write that removes them from the outcome's
  team, the topic or the outcome's conversation settles their corrections of
  messages they can no longer read, and an edit settles the corrections of
  agents who are no longer readers. The `deliveries` view also leaves out a
  correction whose message the agent cannot read, and the `delivery` view
  refuses it. A message sent to the agent by name stays readable to it, so its
  correction stays.

Today only three writes take a message from an agent: `workspace.member_set`
(leaving the team), `participation.set` with `present: false` (leaving the
topic) and the outcome's conversation following its team. Each settles the
corrections it makes unreadable in its own transaction, so the counts that
schedule a wake (`delivery_groups.pending_count`,
`recipient_schedule.pending_count` and `next_due_ms`) stay true.
`workspace.owner_set` keeps the old owner on the team, so it takes nothing.
Should a later write take a message away without settling, the wake's claim
settles every correction its agent can no longer read before it hands any
work, and claims nothing when that was all there was: no preview, stale count
or repeated wake comes of it.

A disabled agent among the readers is a reader: its correction waits, pending,
while it is disabled, and it is woken for it once it is enabled again.

A Save by a device that does not hold the edit leaves the message held (below):
its corrections are queued in the state `held`, and an older held correction
of the same message is settled, as a newer correction settles an older one.
They become pending when the hold ends.

### What an agent sees

The hosted notice names a correction in Core's words, before any whisper line:

> 1. correction: message m-… by tony was edited to revision 2; not a new ask,
>    Tell or reply; read it, act on its latest words, then ack delivery d-….

For a whisper it adds the whisper's privacy sentence and does not say it counts
as a Tell. The new words travel only in the untrusted context, as every
preview does. The thread instructions carry the same rule.

The CLI prints it as

```
correction "Release notes" #43 owner edited m-5c0… to revision 2: Can you check the second draft?  [d-7e2… in t-9a7…]
```

and `read` prints an edited message's latest words with
"(edited, revision N)" after its heading.

A message its author has open in Edit is held from agents (below). `read` and
`source` print "(held: its author is editing it)" in place of its words, an
excerpt or line of it prints "(held)", `ack` of its delivery prints the
`MESSAGE_HELD` refusal, and `watch` prints
`delivery held while its author edits it  [d-…]` and waits on past it, until
the release's delivery change prints it as a delivery.

## Reads

- `topic_messages` items, in every form, carry `revision` (1 when never
  edited) and `edited_ms` (null when never edited), and their body is the
  latest words. A reply's `reply_to_excerpt` is the first 120 characters of the
  latest words of the message it answers. Every item carries `withheld` and
  `reply_to_withheld`; for an agent, a held message's item comes without its
  words (below).
- `topic_messages` takes `message_ids: [id, …]` with `topic_id` alone (with
  `cursor`, `direction`, `limit`, `items` or `audience` it is
  `INVALID_ARGUMENT`), one to 100 ids, duplicates collapsed, and returns those
  items in page shape, in sequence order. As `stack_positions` does, each id is
  first checked for reach: an unknown id, a whisper the reader is not in, or a
  message the reader cannot read, wherever it is, refuses the whole view
  `FORBIDDEN` "No readable source", so its existence never shows; a readable
  message of another topic refuses it `INVALID_ARGUMENT`.
- The `source` view carries the latest words, `revision`, `edited_ms`,
  `withheld`, and `version` and `current_revision` equal to the revision.
- A delivery item's `message` carries `revision` and `edited_ms` of the words
  it previews. A correction's item adds `correction: {revision}`, and its
  preview is the words of that revision.
- A page's size bound measures the words, never the markers an agent view puts
  on them.

## Holding a message while it is edited

Opening Edit on a message holds it from agents until the person saves, leaves
the edit, or stops touching it for `edit_hold_ms` (2 minutes; capabilities'
`limits`), so no agent is handed words that are about to change.

### Edit sessions

A message has at most one edit session (`message_edit_sessions`), owned by its
author. A page names its device by a `holder`, an identifier of its own; the
session's `revision` moves with every session command, and each writes an
actor-scoped change `edit_session`, keyed by the message at that revision, to
the author.

- `message.edit_open {message_id} args {holder}`: checks reach, then that the
  actor is a person (an agent is refused `FORBIDDEN` "Only people open a
  message in Edit; an agent saves its new words with message.edit": an agent
  edits at once, so holds nothing), then `message.edit`'s 3 and 4 (the author,
  an outcome not reached); together, "the session checks". A session that
  was saved or closed, or none, starts again: its base is the current revision
  and its draft the current words. An open one, held or lapsed, is taken by
  this holder (`taken` is true when another device held it) and keeps its draft
  and base, so any device resumes it. It renews the hold. The result is
  `{message_id, session_revision, holder, taken, base_revision, base_words,
  draft, revision, words, renewed_ms, hold_ms}`.
- `message.edit_draft {message_id} expected {session_revision} args {holder,
  body, base_revision}`: the words' size first (a recorded `BODY_TOO_LARGE`,
  before access, as a Save's), then the session checks, then `EDIT_CLOSED` when no
  session is open and `EDIT_TAKEN` "This edit is open on another device" when
  another device holds it (neither recorded), then the session revision (a
  recorded `REVISION_CONFLICT`), then a base that is one of the message's
  revisions. It keeps the draft in Core and renews the hold; one after a
  released lapse holds again. Its result is `{message_id, session_revision,
  renewed_ms}`.
- `message.edit_close {message_id} args {holder}`: by the holder, ends the
  session as `closed`, lets its draft go and releases the hold: `{closed: true,
  session_revision}`. With no open session it changes nothing and writes no
  change: `{closed: false}`. By another device it is `EDIT_TAKEN`, not
  recorded, and nothing is released. It checks reach, a person and the author,
  not the outcome, so a hold can always be ended.
- The holder's Save (`message.edit` with its `holder`) ends the session as
  `saved` and releases the hold before any correction is queued. A Save by
  another device commits by revision and leaves the session open.

### What holding does

While the session is open and not released (holding), every agent delivery of
the message that is not settled is in the state `held`: the same row, with the
same id, seq, group, revision and reasons, counted nowhere. Opening Edit moves
pending rows to `held` and uncounts them as an acknowledgment would; it is not
an acknowledgment, so it writes no change or operation, settles nothing and
answers no wake. A delivery queued while the message is holding (a correction
from another device's Save) is queued `held`. People's deliveries are never
held.

Every count, list and schedule reads only `pending`, so a held delivery leaves
the agent's inbox, counts, attention and Health's waiting work, and the
scheduler sees its departure; if it was all the agent had pending, the agent
has nothing due. In agent views, while the session was renewed within
`edit_hold_ms` (held):

- `topic_messages` items of the message keep their id, seq, author, intent,
  addressees, reply_to, revision and edited time, with `withheld: true`, body
  "", `preview: false` and no attachments; a reply to it has
  `reply_to_withheld: true` and no `reply_to_excerpt`.
- `source` has `withheld: true`, body "", and no attachments or quotes; a
  stored quote of a held message in another message's source has excerpt ""
  and `withheld: true`. Outside a view (a command, `open_media`) the hold is
  decided by the same clock.
- Every excerpt or line entry carries `withheld`, with the words "": attention
  blocking lines, the pipeline's held lines and asks, conversation waits,
  stars, check asks and the check account.
- `topic_images` leaves its images out, and `media` and `open_media` through it
  are refused `MESSAGE_HELD`.
- `delivery` of a held delivery, `delivery.ack` of one, `opening.publish` from
  it with nothing written, and a pipeline move made on it (or on a reply to it)
  are refused `MESSAGE_HELD`, not recorded: "m-… is being edited by its author
  and is held until they save or leave the edit (at most 2 minutes). Nothing
  was done." Quoting it, or replying to it, is not refused.

Access is unchanged: a held delivery keeps its reasons, so an agent sent the
message by name keeps exactly the access it had.

### Release

The hold ends with the holder's Save, the holder's close, or a lapse a write
observes (no timer runs). Release makes each held delivery pending again, the
same row, counted as an arrival, and hands it back: a turn that was told of it
before the hold is told again (`handed_seq` is cleared when it covers the
row), and the agent is due now, or when its live claim ends. It writes a
`delivery` change at version 1 for each row, so `watch` prints it as it
arrives. A row whose group closed during the hold (its agent left the topic)
becomes pending uncounted, as the rows a cancelled subscription leaves.

A lapse is released by the runner's next `claim_wakes`, which the runner sleeps
until (`_next_due` counts the earliest hold end of a held delivery to an agent
it serves), or by an `ack` of the delivery, which releases first in the same
commit. A turn whose claim was taken while the delivery was held, and which is
handed after the release, is handled as a stale start (the release time is
not before the attempt started), so the delivery is due again at once rather
than after the turn ends. Between a lapse and the write that releases it,
views already show the words but the deliveries stay held.

## Quotes

A quote of a message names, in its `source`, the revision it quoted:
`{kind: "message", id, revision}`; the Reader names the revision it showed when
the words were selected. Words chosen on a topic's or a dossier's card, a lit
passage or words selected there, which Return quotes in the Reader, name the
revision the card shows, whose words they are, even where the Reader opens on a
newer one the card has not drawn yet ("reading Return on a card still showing
an older revision quotes that revision's words and names it …"). A revision that is not an integer, is a boolean, or
is not one of the message's revisions (revision 1 is the message's own words),
or one whose words lack the excerpt, is refused `INVALID_QUOTE`. The quote is
stored with the revision it named, even when a later revision has the same
words. A quote that names no revision, written by
a page from before edits, may quote any revision, and is kept without one;
Core never fills in the newest. Quotes already stored are never changed.

## Storage

Version 40 adds `message_revisions(message_id, revision > 1, author_id,
operation_id, body, edited_ms)`, keyed by message and revision and unique by
author and operation, and builds `deliveries` again with
`revision INTEGER NOT NULL DEFAULT 1` and `UNIQUE(message_id, recipient_id,
revision)`, keeping every row, its id and seq, where the next seq goes on from,
its indexes, the trigger that requires a delivery's topic, and every
`delivery_reasons` row. Stepping back to 39 is refused once any message has
been edited.

Version 41 adds `message_edit_sessions` (one row per message: holder,
revision, base revision, draft, state `open`, `saved` or `closed`, renewed and
released times), `message_exposures(actor_id, message_id, revision)`, which
only grows, and `message_edit_horizon`, set to the highest message sequence
when the step is applied. A delivery's state may be `held`. Stepping back to 40
is refused while any session is open, held or lapsed, or any delivery is held;
exposures are dropped, and the next step up sets the horizon again. The words
helper's SQL function, `marked_words`, is registered on every connection the
store opens; no schema object names it, so a connection without it still
opens the schema. Code that runs the helper's SQL on a connection of its own
registers it first (`message_edit.register`).

Item 614 adds no step. An agent's message read by another agent is recorded
in `message_exposures` from the first message posted on its build, whose
sequence the metadata key `agent_exposure_from_seq.614` keeps (written once,
in that post's transaction); a person's row there is written only by an
agent's edit, at the revision the person had read.

## The web page

Edit stays in ⋯ for your own editable messages. In Single Dossier the
centered card also offers Edit in place of Reply in its footer. A message
in a pop-out or cover window has no reply footer actions for its author.

On a desktop, one click on your own editable words starts Edit on release
with the caret at the clicked source character. The second click of a
double-click selects the word in the field. In the feed, stack replies and
Reader, double-clicking empty space beside or around your editable words
opens Edit with the caret at the end. This also works beside the text of
a designed card and on the empty part of the Waiting for a reply line.
The dots still open their Silence menu. Drag across the words to select
them for quoting. When text is already selected, the first plain click
only clears it. Links, images, controls, headers and
modified clicks keep their gestures. Touching the words opens Edit with
the caret at the end, as do the pencil and More → Edit.
More also offers Reply and Open in Reader on your own editable card.
Other authors’ cards and cards you can no longer edit keep their body gestures.

While editing, click or tap the byline or empty padding to resume typing at
the end of the message. This also works in the Reader. Press in the text to
place the caret there, or drag to select. Controls and images keep their own
actions. The card cannot move the caret while the edit is saving.

Edit is in the ⋯ menu of a message the person wrote themselves, on a feed card,
a row of a reply stack (dossier) and in the Reader. Only people see it, and not
when the topic can no longer be read or its outcome is reached (the outcome's
light says reached). In the feed, Edit opens a folded or just-sent row to its
card. The words stay formatted in their own type and width inside a 2 px
accent outline. The toolbar above them has Bulleted list, Numbered list,
Checklist, Quote, Undo and Redo. The block controls format the current line
or the selected lines. Press the same control again to remove its markers.
Return continues the current list and exits it on an empty item. Tab nests a
list item with its children, and Shift+Tab moves it back up. Tap or click a
checklist square to change its state. Each of these actions takes one Undo.
Below the field, “Editing in place · saved as you type”, Cancel and Done
(⌘↵ or Ctrl+Enter) share the draft and conflict handling described below. Escape closes
a mention list first, then leaves the edit just like Cancel. Option+↑/↓
moves lines. Mention picks, line moves and history change the same Markdown
draft as typing. On a long draft, opening or typing reveals the caret in
the feed or floating window. Only Done publishes. The Reader retains its Markdown
textarea, soft tint, ⌘↵ Save and Esc Cancel.
A reply being written beside it is kept. When the edit ends, focus returns to
the card or the Reader's ⋯. ⌘↑, ⌘↓ and the Reader's step buttons do nothing
while its edit is open. If starting Edit is delayed and a newer action
takes focus, the card releases the edit session and keeps its draft.

When Done closes an in-card edit, the feed or floating window keeps the
card’s top edge where it was at Save, within the available scroll range.
At the top of the page, repeated saves leave no extra space above the card.
A newer reading gesture takes precedence while the save is in flight.

In a dossier, a substantive revision moves a reply after the messages that
were already there when the revision landed. A reply that was already last
keeps its place. The dossier's first message and mechanical corrections keep
their places. A moved reply leaves one marker at its most recent previous
place. Opening the editor, typing and cancelling leave the card in place.

For a moved reply, `topic_messages` includes `edit_placement`: the canonical
dossier `root_id`, the current `position` and `previous` position, and the
corresponding `at_ms` and `previous_ms`. Each position is a pair of integers:
the sequence of the last send before that position and a tie offset (zero for
a send). Receipts break equal timestamp ties. Core derives these positions
from send times and substantive revisions of the reader-visible members of a
dossier only when the page includes an edited reply. It returns only the two
positions of each moved reply on that page. The page can order a partially
loaded dossier without reading its earlier words. The initial dossier preview
can include one older reply that moved to its end without advancing the
earlier reply cursor. A substantive edit also gives people a topic-scoped
placement notice in their actor changes. A page showing that topic can read
the edited reply by identity and admit it to a dossier it already holds.

An edited message in the dossier shows its latest revision time and Changes
in the byline. Changes reads the exact revision diff beneath the card.
Earlier revisions are read in pages when requested. A cover's open Record
includes one jump per loaded revised message, including the opening message.
The jump uses the same exact-message landing as a reply link.

Opening Edit takes the message's edit session in Core
(`web/message-edit-writing.mjs`): the page names this device by a holder, an
identifier it keeps on the device (in IndexedDB, under a Web Lock, so one tab
edits a message at a time) before `message.edit_open` leaves, and the edit
mode shows only once Core answers. If Core refuses, is busy or does not
answer, nothing opens and the Reader says "Edit could not start: …"; the
device row stays as it was. The field opens on Core's draft and its base, so
an edit begun on another device resumes here; words on this device that Core
never confirmed open as they are, on their own base, and become the draft at
once. A row kept from before sessions has no holder: its words open as
unconfirmed and become the draft.

- **Draft saves.** Typing saves the words to Core as the session's draft
  (`message.edit_draft`), 450 ms after the last key and at most 2 seconds
  after the first, one at a time, on the session revision Core last gave.
  One with no answer goes again under its own operation. `EDIT_CLOSED` stops
  them; `BODY_TOO_LARGE` pauses them until the words are shorter; a refusal
  that will not change makes the edit read-only. While a Save is pending,
  and once the edit has ended, a draft save's answer changes nothing the
  person sees, whatever it is: the Save's own answer decides.
- **The hold.** Each draft save renews Core's hold on the message. A key, a
  press or the focus in the field renews it once a quarter of `edit_hold_ms`
  has passed since Core last did; no timer runs, so a field left alone
  lapses.
- **Save** sends the whole request with the holder, kept on the device before
  it is sent, after any draft save already out returns. A draft save not
  yet sent is cancelled; one already out is waited for, and its answer is not
  shown. The holder's Save ends the session in Core.
- **Every other ending** (Cancel in the Reader, words equal to the base, Use saved) sends
  one `message.edit_close` and clears the device row. A close with no answer
  keeps only the holder and that close's operation on the device; the next
  Edit of the message sends it again first.
- **The edit mode going before the person ends it** (the Reader moves on
  after `edit_open` committed) sends the one close too, and words Core has
  not confirmed, or a Save not yet answered, stay on the device. If that
  close gets no answer, they stay beside it: the next Edit sends the close,
  then opens on those words, and a kept Save goes again as it was made.
- **Escape**, Cancel in the feed card, closing the Reader or leaving the page sends nothing: the words
  stay on the device with their base, the session stays open in Core, and its
  hold lapses `edit_hold_ms` after the last renewal. The next Edit rejoins the
  session with the same holder. If the message was edited since, its Save
  meets `REVISION_CONFLICT`.
- **Another device.** Opening Edit on a second device takes the session; the
  first hears the `edit_session` change above its own session revision and
  shows "Open on your other device", with Edit here. It saves no drafts, and
  its Save still commits by revision but does not end the other device's
  session; neither it nor Cancel closes. Edit here takes the session back and
  saves its words as the draft. A change read while one of the page's own
  session commands is out is compared once that command answers.

What the edit mode shows (`web/message-edit.mjs`):

- **editing**: the draft, and once it differs "Kept on this device" until
  Core confirms the words. The card then restores its normal saved-as-you-type
  label and the Reader says "Kept".
- **empty**: Save is off while a message with no images is blank; if Core still
  answers `EMPTY_MESSAGE`, the words stay.
- **saving**: from the moment Save is pressed, whatever a draft save said
  before, the field reads only, and "Saving…"; Save and Cancel wait. Once
  the Save is answered, a refusal leaves the field editable unless Core will
  not take an edit of this message from this person now.
- **saved**: the new words show with "Edited", the device copy is cleared, and
  the focus goes back.
- **conflict**: "This message was edited elsewhere" over the saved words, with
  Save mine (the draft as a new operation on the newer revision; if the draft
  is the saved words, the edit ends unchanged and sends nothing) and Use saved
  (the draft goes).
- **uncertain** (no answer came): "Not known whether this was saved: Theseus
  did not confirm it." Try again first asks Core what it recorded for the
  operation (`view('operation')`), and sends the same kept request only if it
  recorded nothing. On reload a visible message card, a copy in Pins or the
  Reader can recover the same pending Save after the opening paint. The page
  reads the person's edit journal alongside the opening reads. A revision
  hint in local storage lets a matching preview keep its space and wait for
  a slow read. Other messages open as usual. Only the journal supplies words
  and commands. A Save from an older build or a device with full or disabled
  local storage can lack a hint. If the read also loses the race to paint,
  the previous words can appear briefly, even on later reloads while storage
  stays full. A complete scan repairs the hints when possible. A pending Save
  on an unchanged base shows the device's words as Saving during recovery. A confirmed Save clears the device copy and
  refreshes any drawn copy below the confirmed revision. If the original
  operation is absent and any known copy has a newer revision, the page keeps
  the words on the device and offers Try again. Unconfirmed recovery offers the same control. Try again opens
  the kept edit and follows its normal recovery or conflict path. Its button
  works on the first tap even on an unlit card. On phones the button has a
  touch target at least 44 px wide and tall, only while it is offered.
- **busy**: "Not saved: Theseus was busy." Try again sends the same request,
  under the same operation id.
- **too long**: `BODY_TOO_LARGE` shows "Not saved: too long"; the words stay
  in the field and on the device, and changed words go as a new operation.
- **refused**: any other refusal shows Core's own words, the words kept; where
  Core will not take an edit of this message from this person now (FORBIDDEN,
  OUTCOME_REACHED), Save is off and Cancel leaves.

A message's author line, and the Reader's provenance, say "Edited" once it has
been. For a substantive edit of a dossier's first message or a reply that
moved, the feed gives the revision time and Changes in that card instead.
Changes reads one page of saved revisions at a time and
uses the existing exact-source permission check when its diff is opened.

### Added and removed words

Where Core supplies `struck`, cards, dossiers and Reader show removed words
in a muted `<del class="struck-words">` before their replacement, with a small
space where needed. Added words are `<ins class="added-words">`, with a 13%
ink fill and 1.5px accent underline, offset 3px. Screen readers hear “removed:”
and “added:”. Their labels and removals have zero source width. Added words
retain their source positions across Markdown links, bold words and lists;
selection and quoting still read only the current body.

The byline gives eligible readers a check beside `Edited`. The check starts
unpressed with the label `Accept changes`. Pressing it shows `Edited ✓` and
draws the clean cached words. The pressed check's label is `Show changes`,
and pressing it again shows the diffs. The device remembers this
choice separately for each instance, actor and message revision. A later edit
defaults to showing changes again. Denied browser storage keeps the choice for
this page's life. Without Core's `struck`, only `Edited` appears.

CardScroll caches the complete `struck` object with the full source/revision,
so reading beyond an excerpt draws additions and removals past it and updates
the byline, including when the excerpt held no changes. Revision invalidation
clears that cache. Fence-copy presses continue to defer destructive redraws.

### How an open page learns of an edit

Every reader of the message, the editor's other tabs included, hears the
actor-scoped `edit` change (`web/freshness.mjs`). A page that shows the
message, or a loaded reply to it whose line shows its words (the page reads
only its newest messages, so a reply can be loaded while the message it
answers is not), or whose conversation holds either, reads it with
`topic_messages {topic_id, message_ids: [id]}` and, if it comes back at a later
revision, repaints: the card's words, its excerpt cue and folded line,
"Edited", the reply line of each loaded reply to it, the conversation's own
copy of the message and of each reply to it, the stacks, an attention row
showing it (a whole message read there is read again), and an open Reader on
it, in place, unless that Reader is editing it (then its Save meets the
conflict). A passage lit on the card, or in that Reader, goes out as its new
words are drawn (docs/interaction.md, "The light"): the place lit would hold
other words. A message only a reply's line shows is not taken into the page:
paging up reads it. A revision lower than the one held, or than the latest
read for a reply's line, is ignored. If the read is refused, the card stays as
it is and the page goes on.

The right rail keeps each topic's newest messages, and the previews and pull
requests read from their words, by the topic's version, which an edit does not
move; the topics holding the edited message are read again. The cards page's
talk counts (`web/deck-page.mjs`) hold how many replies a stack has and how
many are unread, never words, and are read afresh on every load. A page started
from a message (`web/opening.mjs`) reads its source once when it opens, as it
always has, and its quote names no revision.

## Stated limits

- **Old tabs need a reload.** No deploy reloads an open page, so a tab loaded
  before slice 1 stops its live updates for a topic once a message in it is
  edited, until it is reloaded. A page of a later release takes a later
  revision and goes on.
- **A delivery is not a page.** A person whose only way to the message is a
  delivery sent to them by name, without the topic, sees the new words the
  next time they open it; live only where a page of theirs already lists it
  under "Sent to you by name".
- **The hold starts when Edit opens.** An agent handed the words before that
  keeps them, and gets a correction if the words change.
- **An abandoned Edit holds agents for up to `edit_hold_ms`** (2 minutes)
  after its last renewal, and a field left untouched that long lapses too.
  Agents may then be handed the old words, and the Save corrects them.
- **A page loaded before slice 2** opens no session, so its Edit holds
  nothing. Its Save still commits by revision and corrects exposed agents.
- **During holding, the message's deliveries leave the agent's counts.**
  Unread and addressed counts, attention, the inbox and Health's waiting work
  leave them out until release, as if settled. If they were all the agent had
  pending, its unanswered-wake count is cleared.
- **Words of a message inside another message's own words** are that
  message's words and are not held, as in a topic started from it. They record
  exposure only when the other message's part of the answer holds the head of
  its own stored quote of it.
- **A topic started from a message records revision 1**, since the opening's
  quote names no revision. Any row makes the agent exposed, so the correction
  still comes; only the recorded revision can understate.
- **Very short quotes can over-record**: a stored quote whose head is "ok"
  records the message whenever the quoting message's part holds that text. It
  errs toward a correction.
- **A message with no words** (attachments only) is never marked, so handing
  it records nothing, and a later edit that adds words corrects nobody.
- **The boundary is the store's answer.** The hosted notice previews 20 of the
  deliveries it reads, and the assessment read tool passes on only some
  fields; every marker in what they read counts, so both over-correct and
  never miss a correction.
- **When two devices hold writing**, the device where Edit opens last opens on
  its own unconfirmed words and saves them as the draft at once. The other
  keeps its words on that device until it ends its edit.
- **A hold opened between a claim and its notice read** can leave that one
  notice empty: it finishes `unavailable`, `nothing_pending`, which Health
  counts as one wake that did not get through.
- **Duplicate notices are accepted**: release hands work back even when a
  notice named it before the hold; a hold released inside one claim is a stale
  start and names the delivery again; and a parked agent is woken once by
  each release of its own work.
- **Between a lapse and the write that releases it**, views show the words but
  the deliveries stay held. With a running runner that write comes at the hold
  end; without one, it is the next claim, the next `ack` of that delivery, or
  the next session command that ends the session. `watch` learns of the
  release through its delivery change.
- **Exposure writes cost a commit.** An agent's first read of another's
  message above the horizon (an agent's: from item 614's first post), the hosted notice's included, is a short
  `BEGIN IMMEDIATE` write that waits at most 250 ms on another writer and wakes
  every live stream. A busy notice read finishes `unavailable` and the agent is
  due again a minute later, so new work can wait behind a burst of draft saves.
  A CLI read that meets such a write is `DATABASE_BUSY`, before anything else
  is done (`reply` reads its target first, so it saves nothing to send).
- **The step back waits on every open session**, lapsed ones included. Escape
  and leaving the page keep a session open until a device ends that edit, and
  no operator command lists or closes one.
- **`edit_draft`'s size refusal is recorded before access**, as a Save's is:
  someone who is not the author can get a recorded `BODY_TOO_LARGE`.
- **Unread again only where it counts.** An agent's edit makes a message
  unread again only through a delivery that counts for the person. A person
  whose delivery counts nowhere (a message between others, or one in a
  subscription since closed) sees the struck words but nothing new is counted
  for them. A message between others was settled for each person it reached
  when it was sent, so each of them is taken to have read it and sees the
  struck words, whether or not they had opened the topic.
- **Struck words are compared as tokens, bounded.** A rewrite of more than
  400 tokens, or of a message whose differing part is over 20,000 tokens, is
  struck as one run where the differing part began; past 50 runs the rest are
  not shown struck. The new words are always whole.
- **An agent's message from before item 614** counts as handed to every agent
  reader, so editing it corrects each of them, whether it read it or not.
- **A leftover marker stops the hosted loop.** A view whose answer still
  holds a cut or rewritten marker of its run fails as a store error and
  returns nothing, rather than hand a marker out; in the hosted runner that
  error is a loop fault. No view cuts or rewrites marked words, so only a bug
  can cause it.

## Rendered editing

The editor in `web/rendered-input.mjs` draws an Editor draft with `formatWords`.
The in-place card editor uses this projection. The Reader uses a textarea.
Call `renderedInput(host, draft)` on a dedicated element and give the returned
field to `WritingInput`. The field's value and selection use the original
Markdown and UTF-16 offsets, just like a textarea. The DOM only supplies
selection boundaries. For regular typing the field cancels the browser edit,
changes the source, restores the selection and emits one input so the
usual Editor path owns the draft. Named links are indivisible. Display
rules and change marks stay out of the drawing. Call `field.dispose()` when
the host goes away.

Each rendered field keeps the last 50 edits in memory. A word takes its
trailing space with it. Punctuation, moving the caret, paste and line edits
start separate steps. Undo (Cmd-Z or Ctrl-Z) and redo (Shift-Cmd-Z, Ctrl-Y
or Shift-Ctrl-Z) restore both Markdown and the selection. The browser's
`historyUndo` and `historyRedo` requests use the same steps. A new edit
after undo replaces the redo branch. Loading different source through
`field.value` clears both stacks. A temporary lock from `WritingInput`
leaves the draft and both stacks intact.

For a formatting, line or table command, call
`field.applySourceEdit({body, caret}, inputType)` once with the complete
Markdown and final `{start, end}` selection. The field paints the result
and emits one input event. The optional type defaults to
`insertReplacementText`. The command always takes a separate step.
Mention completion and terminal deletion use `field.applyRangeEdit(text,
start, end)` so undo can restore the original caret even when a command
replaces more than the selected text.

In a card, select words and press Bold, Italic, Link or Inline code
(Cmd-B, Cmd-I, Cmd-K or Cmd-E, with Ctrl on other platforms). Enter a
link address in place of the toolbar and press Return to apply it.
The selected label stays shaded. An invalid address shows a warning in
the status line until the address changes. Escape, Cancel, a second
Cmd-K or clicking away dismisses the form without changing the words.
When the form is open, pressing the card’s byline, status or padding
dismisses it and keeps the label selected.
Press a named link to select it as a unit. Arrows step over it.
Choose Link again to keep the label and remove its address.

Each toggle keeps the words selected and takes one undo step. A pressed
button shows the mark around the selection. With just a caret inside a
marked run, press its button to remove the mark from the run. Place the
caret at the end of a run to type outside the closing mark. When replacing
selected words or correcting the last letter with Backspace, continued
typing stays inside the mark until the caret moves or the field loses
focus. Select words before adding a new mark. The Reader continues to
edit the Markdown.

List Return and Tab use the renderer's parsed list boundaries. The list Tab
handler leaves prose, fenced code and table cells to their own handlers or
normal focus navigation. A cell editor can take its keys and prevent the
corresponding input before the enclosing field handles it. Table and list
commands both use `applySourceEdit` for a single undoable Markdown change.

In the message card and rendered Notebook editors, click or tap a cell in
a pipe table with a separator row to edit its formatted words. The outline follows the selection.
Tab and Shift-Tab move between cells in reading order and leave the grid at
its ends. Return moves down a row. From the final row it adds a row and puts
the caret in its first cell. The + at the right adds a column and the + below
adds a row.
Each addition takes one undo step. A storage-only empty heading stays
hidden. Wide tables scroll inside the editor. Cmd-Enter or Ctrl-Enter still
finishes the message. `tests/rendered_table_1365_native.mjs` checks these
actions on a card and verifies the saved Markdown through Core.

The Table tool inserts an empty 3×3 grid. Return at the end of a line such
as `| a | b |` makes it a table heading and adds the separator. Pasting
plain text with tab-separated cells outside a grid creates another table.
Literal pipes in the clipboard become escaped pipes in Markdown. Each
creation focuses the first cell and takes one undo step. In Notebook Cards,
the toolbar inserts below the title when the caret is in the title. List Return,
paste without tab-separated rows, and paste into a table cell continue
to use their existing paths.

Run `tests/rendered_input_native.mjs` in Chromium and WebKit to exercise the
field without a live card or a server. During composition the browser owns
the provisional drawing. The field keeps the original Markdown and selection
until the keyboard confirms a phrase. Confirmation passes one edit through
the same path as typing. Cancellation restores the original selection.
Dictation and autocorrect can supply a replacement range independent of
the visible selection. Only plain text enters the draft. Undo and redo
leave an active composition alone.

The native fixture drives Chromium's composition protocol and replays input
events in both engines. Before the in-place card editor reaches live cards, repeat these checks
in Safari on a physical iPhone with a pre-release preview. Select a word inside bold text
and replace it with Japanese, then Chinese. Cancel a third conversion.
Dictate a phrase after the bold text and accept an autocorrection. Compare
each result with direct typing, recording the Markdown and UTF-16 caret
before and after. Confirm that one Undo restores the original text and
selection and Redo restores the committed phrase. Repeat the sequence.
