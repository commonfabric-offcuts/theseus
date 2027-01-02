# How a topic reads

A topic reads like an inbox: newest on top, each message answered in the
Reader. This page says how each card shows where the person stands with it
(pipeline items 31, 102, 103, 11, 127 and 475). Nothing here changes a
record; Core says a few more facts per message, and the page shows them.

## What Core says

`topic_messages` items carry four fields, read for the page's own messages
only, through indexes keyed by message. The first three come from
`aim_next/topic_reading.py`:

- `unread`: true while the message waits in one of the reader's unread groups,
  the same deliveries the counts and the New line read, by the one rule both
  read (`SUBSCRIBED` and `ADDRESSED`, docs/attention.md, "In the browser"). The reader's own
  messages are never unread. Marks are not folded in: the page has its own
  (`web/marks.mjs`). An agent's edit of its own message makes it unread again
  for each person who had read it where their delivery of it counts (not a
  message between others, nor a topic they left), and every person who had
  read it gets `struck` in their item, the words they had read that the edit
  took away
  ([message-edit.md](message-edit.md), "An agent's edit, for the people who
  had read it").
- `replied`: the reader's newest reply to the message, `{id, sent_ms}`, or
  null. A reply is in its parent's topic, and the reader always sees their own
  messages, whispers included, so it never names a message they cannot read.
- `yours`: what the reader has written privately on the message,
  `{note, reply, version}`, from their own notes and drafts only, so another
  reader's never shows. `note` is true while their private note on it holds
  words; `reply` while they have a reply from it that is not sent: a reply
  saved there holding words or an image, or the newest reply they prepared
  from it while its send has not been accepted. Preparing a reply empties its
  draft, so without the second a send refused after it (the authority
  changed, or the person left the topic) would leave the reply unsent and
  unmarked. A send is accepted when it made its message, which carries the
  send's operation id; a reply prepared again from a refused one, once
  accepted, answers for it. The count adds the note revision, draft
  revisions and number of accepted sends. Each change advances `version`
  to at least that count and at least one beyond the last version announced
  to this reader for this message. A page respects that last version even
  when an older release counted updates to the retired Draft history.
  This takes one indexed lookup per message and keeps an open tab from
  ignoring the next save. The prepared replies are read by the page's messages
  (`editor_submissions`), never by the reader's whole send history, so a
  page costs the same however many replies they prepared from other messages,
  in this topic or another; so does a save's version
  (`tests/test_reader_bounds.py`).

A save of a private note or a draft about a message, a reply's preparation and
its accepted send record a `yours` change in the writer's own scope, keyed by
the message and carrying that version, so a page showing the card reads the
message again (`topic_messages {topic_id, message_ids: [id]}`), on this
device or another. A refused send changes nothing, so the mark stays.

A fourth, from `aim_next/stacks.py` (`awaiting_fields`), once each message
is placed in its dossier:

- `awaiting_reply`: true on a message of the reader's own, on the record (not
  a whisper), posted from where the rule begins (below), in either topic
  kind, including an outcome's Conversation, that an agent received, until the first
  reply from anyone else ("Waiting for a reply", below). An agent received it when Core delivered its first
  revision to an agent: one it was addressed to, or one taking part and
  switched on when it was sent (the deliveries `message.send` and
  `message.post` write). The correction an edit queues to an agent that
  read the old words is a later revision's delivery (docs/message-edit.md),
  so it is no receipt: a message no agent was handed when it was sent does
  not wait because it was edited after an agent read it. False on every
  other message, the reader's own included. It is read from the messages and
  deliveries as they stand, never stored, so a reload, another device and
  the CLI all read the same.

Where the rule begins is the sequence of the first message posted by a
release that holds it: that post writes it once into the store's metadata
(`reply_wait_from_seq.597`, `record_wait_start` in `aim_next/stacks.py`,
called from every post in the same transaction), and no later post moves it. A
message before it was already in the store when the rule shipped and never
waits, so nothing there starts pulsing on deploy; a store no such release has
posted to has no value and reads as before, with no message waiting. It is a
sequence, not a time, so neither Core nor the page compares clocks. The key
names the shipping that writes it (item 597, this rule's re-ship): the release
that first shipped the rule wrote `reply_wait_from_seq`, and the release that
took it out left that value in the store. Reading it would set waiting every
unanswered message posted since, so it is never read.

Messages naming the reader are read only between the reader's oldest message
on the page and the newest message on the record by anyone else, which the
topic's summary already keeps (`topic_summaries`, work.py), and replies and
thumbs-up by the page's own messages, so the read does not grow as the topic
grows after them.

No table, command or schema step: the metadata table holds the one value.

## Waiting for a reply (475)

After the person posts, their message shows the Conversation's three quiet
dots (docs/conversation.md: the same element, `waitingDots` in
`web/outcome-conversation.mjs`, pulsing in turn in the card's own ink and
still under reduced motion), at the foot of the card, until the first reply
from anyone else, a person or an agent. Named "Waiting for a reply" for a
screen reader and the pointer. Their button opens a popover with one action,
Silence, with a check mark (722). Silence stops only this message's pulse for
this waiting episode in this document: the static dots, waiting words and
underlying request remain. Repainting keeps the choice; another request and
a reload start unsilenced. A reply still arrives and ends the wait normally.

- A reply is what Theseus already reads as answering a message, by someone
  else:
  - a message in the same dossier, after the person's message: a reply to it,
    to a reply under it, or anywhere in a stack joined to it;
  - a message whose `reply_to` names it, wherever it is stacked (a reply
    someone joined to another stack still answers it, as the Conversation
    reads an answer by its `reply_to`, docs/conversation.md);
  - a message on the record after it that names the person, an Ask or a Tell
    to them, in a subject of its own or anywhere (a message for them,
    docs/attention.md); it answers each of their messages before it;
  - an agent's thumbs-up on it, its "got it". One given counts after it is
    taken back: the first reply was made.
- Not a reply: the person's own next message, which waits in its turn; a
  message someone else starts as a new subject that names nobody or only
  others; a whisper to the person (an agent's whisper answers their whisper);
  a person's thumbs-up, which says they read it and understand
  (docs/thumbs.md).
- Never on a whisper.
- Not at all when no agent receives the message: with nobody named and no
  agent taking part, or only people named in a topic no agent takes part in.

Core says it (`awaiting_reply`, above), so a reload keeps it and nothing on
the page starts none. A message or a thumbs-up arriving while the page is
open ends the dots at once by the same rule (`learnAnswered`,
`web/card-reading.mjs`): a message by someone else after the waiting one in
its dossier (its `stack_position.root_id`), replying to it, or on the record
naming the person; or a thumbs-up on it by someone the page knows is an
agent. A message with no sequence is after nothing, and one with no dossier
root is in no dossier, so neither ends a wait by those. A message folded to
one line shows only that line, without its dots.

Checks: `tests/test_topic_reading.py` (Core: addressee, taking part, whisper,
conversation, a person's reply, the reader's own reply, a message outside the
dossier, a reply joined to another stack, a Tell naming the reader, an
agent's thumbs-up and its taking back, a person's thumbs-up, a message to
nobody or to others and an agent's whisper, a message from before where the
rule begins, an edit's correction to an agent that read the topic, and
nothing stored by reading it), `tests/ui_card_reading.test.mjs` (the page's
rule, outside the dossier too, a message with no dossier root or sequence,
and the dots), and `tests/topic_reading_native.mjs` (`native-reading`,
`native-webkit-reading`): "reading dots after the person posts to an agent
…", "reading dots end on a reply joined to another stack, an agent's
thumbs-up and a message naming the person …", "reading dots never show where
no agent receives the message …" and "reading dots on a waiting message sit
inside its card …" (320, 375 and 390 wide and a laptop, light and dark).

## Read cards (31)

A card the person has read sits back on a quieter fill (`--read-card`, light
and dark; an agent's tint is mixed toward it, and its name keeps the full
tint). The person's own black cards do not change. A card keeps how it read
when the topic opened, so cards do not change under the person's eyes while
they scroll; it reads as read at once when they open it in the Reader, reply
to it or thumb it up (here or on another page or device: a 👍 reads its
message in Core, docs/thumbs.md, clearing a mark on it, and taking it back
leaves it read), and as unread while it is marked unread (`readNow`, `web/card-reading.mjs`). The read fill keeps a quarter of an agent's tint in
light and less than a third in dark, so read and unread differ at a glance on a
phone's screen as well as a laptop's.

In floating windows and expanded pin panels, cards keep their full background
when read or marked unread. The New and Unread pills still show reading
state. The Grey setting for agent cards still applies.

The dossier header shows one red **N for you** count for the unread
messages shown in that dossier. It uses Core's unread facts and unread
marks. The existing on-screen read report clears its confirmed messages
from the count, while the cards keep their visit's read appearance.
The count opens the newest message still counted. Opening the topic
needs no additional read for it. Seeing an active decision on the cover
reports the linked original message. After an edit, the cover keeps
its original question and the revised Record words remain unread until
seen. The choices stay available until the person answers. The folded dossier
shows an ordinary answer beside the reader’s question and keeps the
decision’s quoted message in the Record.

## Talk between agents (31)

A message an agent wrote by name to agents only, with the reader not among
them, not its author and not the author of what it answers, is dimmed until
the pointer or focus is on it (`agentTalk`), unless the person marked it
unread, so its Unread pill reads at full strength. A tap or click on its line or card
lifts the dim for the rest of the visit (`wakeOnPress`), so a phone needs only a
tap. Such a message is also between others, so on a person's page it is
already folded into one quiet line (docs/attention.md). An open card keeps
the words, author and time at full opacity. At rest its edge, author chip and
tint use 62% strength over a solid surface. Chat bubbles quiet their outline
and face instead. A name the page cannot place is never taken for an agent.

## Opening the Reader on a phone (2034)

The first tap on a message's words lights the card and starts opening its reply.
Scrolling or touching elsewhere cancels a reply that is still opening.
A second tap on those words opens the same message in the Reader, even if
the reply is still opening. The tap can land on a different word. A drag
and the card's own controls retain their own actions.

At widths up to 760 px, the Feed reserves one heading line and a 44 px action row above the
cards before their first paint on a fresh, unread or in-place opening. A
muted line marks the heading while it loads. The compact summary keeps the
same height when the read finishes. Show all shares the action row with the
counted Dossiers action and reveals the whole summary, including questions
and Moving titles. Details open below the row without scrolling the page.
The page can scroll in both states. Show less keeps the action row at the
reader's touch point as the summary folds to the latest rows.

## You replied (102)

A card the person has replied to shows a reply arrow on its author line,
beside the time. It sits there rather than in the card's upper right so the
message bar, which floats over the lit card's top corner (docs/interaction.md),
never covers it. Under the pointer it says "You replied at …"
(the shown time, docs/times.md; its title has the date), and a click opens the
reply in the Reader, opening its stack first when the stack folds it away. On a
phone a first tap shows the same words, as the pointer would, and a second tap
on the arrow or its words opens the reply; a tap anywhere else puts the words
away. A reply written while the page is open moves the arrow at once
(`learnReply`).

## Your note corner (649)

A message with your private note shows a small note corner; pressing it opens
the composer to that note. The shortcut is on the drawn message card, with the
existing note glyph and an “Open your private note” name and tooltip. Pointer,
keyboard and a phone's first tap all open the Reader directly to the exact note.
The reply and its destination stay as they were. A note saved without a caret
opens at the end of its words and can return to the reply without an error. The time's passive marks and
collapsed dossier rows keep their existing behavior.

The corner follows Core's reader-scoped `yours.note`: no corner for an empty
note or another actor's note. It disappears when your saved note is emptied.
Opening uses the existing foreground source/editor read, retains writing during
a slow or failed read, and permits retry from the same corner. Unavailable
sources retain the existing note recovery with saving held. No note text is put in the
feed or the shortcut's attributes. The `reading item 649` native cases in
`tests/topic_reading_native.mjs` cover these branches at 320, 375, 390 and laptop,
light and dark, in Chromium and WebKit. Measured bounds use a named 1px tolerance.

The corner takes its own 44px row in the card's normal flow, after the message
and its controls. Later reaction controls insert before it. The inline reply
opens below the corner, whichever arrives first and even after a repaint.
The `reading item 1996` checks aim at the corner, let the saved reply load,
then tap the original point. Both touch and click must still reach the note.

A dossier root stays static so its tab still belongs
to the folder. A covered reply keeps the card system's ordinary bottom padding
and overlap allowance below the corner: the next sheet covers no part of its
target. Root and last-reply notes remain distinct. The B1/B2 cases measure
containment and test points across the full target, including its bottom edge,
then press the actual corners and the message words separately. Their named
1px layout tolerance permits rounding, never covered hit area.

## What a card carries (127)

A card shows the author in a single pill. When the name and metadata do
not fit together, the Unread chip and time move together below the name.
A name wider than the entire header ends in an ellipsis.

A card shows at a glance what its message carries: a small, quiet glyph in
its author line, just after the time, for an image (a picture; "Has 2 images"
for more than one), for the person's own private note (a page), and for a
reply they saved and have not sent (a pencil). They are marks, not controls:
no Tab stop and no press of their own, so a press on one opens the message
as a press anywhere on the card does. Each says its words as its accessible
name and its tooltip ("Has an image", "Your private note, which only you can
see", "Your reply, saved and not sent"), so a screen reader hears them with
the card; a whisper's card, whose name is set to say who it is to, says them
in that name after its time (`paintWhisperAuthor`, `web/whisper-choice.mjs`). They are drawn in the line's quiet color (`--muted`), which every
card face sets for light and dark, and held to the time (`.together`), so a
line that wraps keeps them beside it; a message from before times were kept
shows them after its name (`carriesOf` and `paintAuthor`, `web/marks.mjs`).
The card's star (item 376) shows only on a lit card but always has its place
after them. On a marked line that place is kept at the end of what comes
before the star (the time and its marks, or Edited), and the star sits in it
taking no width of its own (`aim.css`), so a line the marks fill wraps with
its star rather than leaving the star alone on a line that shows nothing.
A message that heads a reply stack shows them on the stack's head row too,
beside who started it, since that row stands for the message while its card
is folded into it (docs/reply-stacks.md, "The head"). The row's second line
never wraps: on a narrow tab who replied and what is new give way first, then
its marks, whole glyphs dropped from the end, then who started it, cut short;
the reply count always shows, as it did before the marks, so a phone may show
fewer marks there than the card does. The dossier's title bar glyphs (item
473) take none of that row's room while they are hidden: the tab reaches as far
as it does without them, and they stand on the folder's paper past its curved
corner, inside its right edge. Selected on a phone, ⋯ takes the few pixels it
needs there back from the tab (docs/reply-stacks.md, "The title bar and the
message bar").

They follow the person's writing as Core keeps it: a note saved in the
Reader, or a reply saved there or on another device, marks the card once its
`yours` change is read (`TopicViews`, key `yours:<id>`); a note emptied, a
reply emptied or a reply whose send is accepted takes its mark away. A reply
whose send is refused keeps its mark until a reply from that message is sent.
Another reader's note or draft never marks a card. `tests/card_marks_native.mjs` (`native-card-marks`)
checks them in Chrome and Safari's engine at 320, 375 and 390 points with
touch and on a laptop, light and dark, and at every width that a marked line
holds no line showing nothing and the star's place stays inside the card,
that every head row shows its reply count whole and only whole marks, that
at 390 a dossier whose first message carries a picture alone keeps its image
mark and who started it whole once a tap selects it and its title bar shows ⋯
("picture-only head row at 390px …"), and that a whisper's card says its marks in the name the browser gives it. In
Safari's engine that name is read from Playwright's accessibility snapshot,
whose line for the card is quoted whole when the name holds ": ", as an image's
"Image: screen.png" puts there; the check reads either form back to the exact
name.

## Reply stacks (103, 283)

A message and every loaded reply to it, and to those replies, read as one
stack. The full contract is in docs/reply-stacks.md: what Core records, the
order and folds, and the one file that sets the look. In short:

- A stack reads as a chat. Its first message is on top as one compact row,
  with who began it, its short name, and who replied. The replies run under
  it oldest first.
- The topic's stacks sit newest activity on top, unless the reader moved
  one (⌘↑ ⌘↓). That order is theirs alone.
- Folded, a stack shows its newest reply, every reply the person had not
  read, and any they starred. Each run folded away is one line where it
  sits ("3 earlier replies"), with how many in it are new in red. A click or
  tap opens them in place, and again folds them.
- Open, a dossier of more than seven messages shows its newest seven and one
  row for the rest, "8 earlier messages", which shows them all as rows in
  place for this visit, recording nothing (item 476).
- The page groups messages by the dossier Core names for each, so one
  dossier is one stack whatever of it is loaded (item 550,
  docs/reply-stacks.md, "One dossier, one stack"): its name shows once.
  Earlier messages shows what it loads where its button was, so no stack
  higher up takes another head or another card.
- The conversation page stacks its replies by the same rule. There a folded
  stack also keeps in view an item nothing has settled and an ask waiting
  on the reader, so a card's New tag and "Asks you" are never folded away
  (docs/conversation.md).
- A link to a message a stack folds away opens the stack first and lands on
  the message. That holds for a tag's link, the reply arrow's, a message's
  address and a link written inside a message, which then opens the Reader
  as before. A starred dossier title in the outline opens its dossier through
  the writing guard; the right rail has no Starred section.

The one New line goes under the lowest stack holding anything new, never
inside one. What the page reports as read (`topic.read_through`) is only
what was on screen. A range runs over messages in the topic's order and
ends at a loaded message that was not seen (`seenRanges`). So a folded
reply, or a message between a stack and its new place, is never reported
read. A browser sighting includes the exact revisions in that range. Core
settles each matching delivery in the same transaction and reports the
matched revisions. If an edit arrives first, the older sighting leaves the
edited delivery unread. An already-open older browser can settle first
revisions with its legacy range but must reload to report edited words.
The CLI's explicit read-through and the rail's Mark read act can still
settle the whole selected range.

## Images in a card (474)

A message's images follow its words in send order on the topic page, in a
dossier, in the Conversation and in popped-out message cards (`web/card-images.mjs`).
Pictures from people keep their aspect ratio and fit the card, their natural
size and a height of up to the smaller of 80% of the window and 46rem.
Photos can share a row at a common height when each is at least 160px wide
(100px on a phone). Other pictures use their own row if they are square or
wider than tall. A portrait can share a row at 260px wide or more. Any
picture more than 2.2 times as wide as it is tall gets its own row. A lone
picture on the last row keeps the height of the preceding shared row when its
size and the minimum width allow it. Pictures more than three times as tall as they are
wide show their top at up to 26rem wide, with **Show all** to reveal the rest.

Agents' pictures and compact previews use squares the right rail's thumbnail
size (4.2rem, `.things-thumbs`). Each picture is named for a screen reader
("Image: screen.png"). Before loading, the card leaves room for the image,
using its dimensions when available. As it loads, the topic's reading anchor
keeps the reader's place. A read that brings nothing shows the file name.

Each thumbnail reads its bytes through the message that carries it
(`/api/media/read` with that message as its source), so Theseus gives them
only to someone who may read the message, and the reads
take turns with every other image read on the page (docs/images.md), behind
the composer's own thumbnails, the Reader's and the right rail's. A thumbnail
is read only once its card is drawn as a card within half a window of the
window: a card shown as one row (folded, between others, or behind a dossier's
earlier-messages row) or further away reads nothing, so a long topic's load
reads only the pictures near where the reader is. Scrolling a card near,
unfolding it, or showing an earlier message whole reads its pictures then. When
the topic becomes one the reader can no longer read, the thumbnails go at once
with the right rail's pictures, and the page releases their bytes. A click,
tap, Return or Space on a displayed thumbnail opens the image. A desktop with
a fine pointer uses a floating window, and a phone or coarse pointer uses the
full-screen viewer with an **Actual size** control. See
[Opening images](images.md#opening-images) for the window controls. A press elsewhere on the card opens the Reader. A message with
no image, a file that is not an image and a message shown as one row draw no
thumbnails.

- `tests/stack_native.mjs` (`native-reading`, `native-webkit-reading`):
  "reading thumbnails a message's images show in its card …", at a laptop's
  width and 390, 375 and 320 on a phone, light and dark, with a refused image
  showing its name.
- Read only near the window: `tests/stack_native.mjs` (`native-reading`,
  `native-webkit-reading`), "reading card thumbnails are read only for cards
  drawn near the window …", on a topic of thirty messages each with an image,
  which counts the reads at load and after a scroll, an unfold, the dossier
  and its earlier-messages row opened, and an earlier message shown whole.
  The same case samples every frame before it is painted, at load and after
  a jump to the card furthest from the window, and no square in view draws
  its image's name while its picture is on the way.
  Behind the composer's own: `tests/ui_image_pick.test.mjs`, "a card thumbnail
  waits behind every other image read …".
- A topic no longer readable keeps none of the bytes: `tests/outcome_rail_native.mjs`
  (`native-rail`), "rail a topic the page can no longer read leaves the right rail at once …",
  which counts every picture's bytes the page holds.
- Who may read an attachment: `tests/test_media.py`,
  `test_exact_attached_source_grants_read_but_id_or_unattached_source_does_not`.

## Designed opening cards (824)

A human feed can draw an opening message's optional `design` within its existing
card and dossier controls. The Broadsheet renderer consumes a palette
(`ground`, `ink`, `accent`), a headline face (`playfair-display` or
`dm-serif-display`), crop (`whole`, `photo` or `headline`), loudness and seed.
Absent, unrecognized and removed designs use the ordinary card. Core owns which
messages carry a design and who can read it.

The masthead, headline and source link come from the existing author, dossier
and message. When there is a picture, the caption uses the author's first name
and the message time. The card uses the regular message-authorized
image read. At container widths below 430 px, the image and margin stack and
the type scales down. Text colors that miss 4.5:1 on the selected ground move
toward black or white until the rendered hex color meets the ratio. Broadsheet
requests only the Latin webfonts it uses. The license for each self-hosted
family sits beside the font under `web/fonts`.

Poster (825) draws the title's last word in Anton, tints the lead picture
with its palette, and keeps the message and its links in the footer.
Clipping draws the lead picture as a taped clipping and the same source
words on a Caveat note. Its stamp takes the last two words of the title.
Editorial pairs a Fraunces or Playfair headline with the message's words
and a picture that fills a 4:5 frame through a centered crop. Its kicker takes the site from a written link, and
its byline uses the existing author and sent time. Without a picture, Editorial
uses the full copy column and places the link below the drop cap. The narrower
frame stacks both families' columns. None of these renderers changes the source words,
links or attachments, and they use the same frame and plain-message control.

Swiss, Night, Riso and Telegram load their layout stylesheet from the
document head alongside the shared designed-card rules (835). A document
without that stylesheet gets one lazy link when a renderer first needs it.

An article address on its own line appears in the family's link slot (831).
The slot shows the address's hostname and an outward arrow, or the label from
a standalone named link. The slot keeps that label on one line and shows an
ellipsis when it is too long. Links in a sentence stay in the sentence and can wrap
in sans-serif. A message containing only the address leaves out the empty
prose area. The words that remain in the design map to their positions in the
original message. Moving a link does not change the original words.

**See the plain message** reveals the original source in the same card. The
authored words in the design also support selection and Quote. They use the
original source offsets and revision, including when a standalone link is
drawn away from the prose. Generated headlines, mastheads and captions are
outside the authored words. Copy and Quote still use the canonical message.
Use the plain message to select a passage that spans a separately displayed link in the original.
Reactions, replies, stars, Archive and Select use the ordinary card tools. Editing
opens the original words and redraws the design after saving. The existing
byline shows the revision and its Changes control. Dossier and message windows
keep the design when a card moves into the window. The Reader uses the same
frame when reading a designed opening, with the original message available
through its source toggle. Search results and other excerpt surfaces continue
to draw the ordinary source.

## Formatted words (11)

Cards and the Reader show a message's Markdown (`web/message-format.mjs`):
headings, lists and task lists, tables, quotes, code blocks and rules, with
bold, italics, struck words (`~~`), inline code and links in the lines. It
builds nodes, never markup, so nothing in a message becomes HTML; only http
and https addresses become links (docs/links.md). A backslash before any ASCII
punctuation shows it as written, and before anything else stays.

- **Tables.** A table with a dash row keeps its columns' alignment. When
  every heading is empty, the body starts directly under the top rule. The
  first row keeps its ordinary weight. A folded preview uses the first row
  with words. A partly filled heading still renders as a heading.
  The pipe-table model in `web/pipe-table.mjs` reads a table's Markdown span.
  Its rows are the visible rows, including the first row when it is a header.
  Turning the header off keeps that row as data and writes an empty heading
  above the alignment marks. Turning it on promotes the first row if it has
  content. A blank first row stays visible as data. Sorting keeps a visible
  heading fixed and preserves the order of equal keys in either direction.
  Column moves carry the alignment with them.
  A table without a dash row needs at least three cells per row and at least
  two rows of the same width, with at most one blank line between them.
  A row of another width ends it. A table drawn in box lines, as a
  terminal prints one, is kept as drawn, in a monospace block. A wide table
  scrolls inside its own box under a finger or trackpad. At 760 px and wider,
  message tables in the feed and Reader fill the available width, with a
  compact label column and room for the other cells to wrap. Tables with many
  columns keep a minimum width per column so they can scroll inside their box.
  At smaller widths ordinary tables wrap in the reading area. Tables with five
  or more columns keep room for their labels and scroll within the table box.
  While more of it is off to one side, that edge fades, repainted as it
  scrolls or changes size. A row draws the cells it was written with; a row
  shorter than the widest ends in one empty cell across the rest. An
  excerpt's cut last table row stays as words.
  A cover can request fragment destinations such as `#evidence` when it
  parses a table. Each data row then has a `fragmentLinks` list for each
  cell, with the fragment, label and authored Markdown range. Parsing the
  table for ordinary message rendering keeps those fragments as written.
- **Lists.** Items nest by indent, and each keeps its own number or bullet.
  `- [ ]` and `- [x]` show ☐ and ☑, a mark rather than a control, since a card
  is a button; a ticked item's words are quieter.
- **Code.** A fence closes only on a line of its own marker, at least as long,
  with nothing after it, so a line like `` ```js `` inside it stays code; its
  language is kept on the block (`data-lang`). Lines ending in CR LF read as
  lines. Wide lines scroll inside the code block, beside the Copy control.
  A clipped fence directs the reader to open the message to copy. A click
  on inline code in a reading view copies the displayed code. Where a click
  opens editing, the inline Copy button leaves editing closed. Dragging
  over code still selects text for copying or quoting.
- **Quotes** hold blocks (lists, headings, code, quotes) up to nine deep;
  deeper, the words are one paragraph.
- **In a line** (a paragraph, a heading, a list item or a table cell) the
  words are read once, from the left, as CommonMark reads them: an escape
  first, then inline code, then `[words](address)`, a bare address or a
  topic's id (GFM's autolinks), then bold, italics and struck words. Whether
  a `[` opens a link is read before anything after it, by matching brackets
  past escapes and code as CommonMark finds a link's words; any other `[` is
  words. An address ends at an escape, so `https://a.example/my\_page` links
  to `https://a.example/my`, followed by `_page`, or code, and holds
  brackets, inside a `[` that is words as anywhere else (docs/links.md). Which `*`, `_` and `~~`
  open and close follows CommonMark's rules for runs of them: by the
  whitespace and punctuation (symbols included) on either side, in any
  script, with `_` opening and closing nothing inside a word
  (`card__header and card__body`, `café_menu_` stay as written) and the rule
  of three; `~~` is two tildes exactly. A mark holds a link or code whole and
  never cuts one, and a link's words may hold marks and code. Inline code may
  run over a line end within a paragraph, which it shows as a space, and one
  space comes off each end of code that has one at both. `characters.mjs` says
  what is whitespace, punctuation or part of a word, for the marks and for
  where an address or id may start alike.

In the Reader each heading, list item, quote, code block and table is one
passage, and a paragraph's passages are its sentences. A paragraph is read
once, as its card reads it, and a sentence that ends inside a link, inline
code or a mark joins the next, so the Reader draws what the card draws. The
passages cover the whole message, so what lights is what Return quotes, from the message's own
words; whitespace at its end is no words and is not drawn, though the last
passage still covers it. A Notebook page opened in the Reader is drawn the
same way. A link in any block (a paragraph, a list item, a heading, a table
cell, a quote) opens as it does in plain words (docs/links.md). Every drawn node knows which characters of the message it shows, so a
selection quotes the author's Markdown for what it covers: a whole bold word
with its marks, a list item from its box with its `- [ ]`, a table as it was
written, a link it partly covers whole.

Reading a message is linear in its length: every search for a closing mark
or code remembers where it stopped, whether each `[` opens a link is found
in one pass before the words are read, a link's words are read once,
and a link's target is read as an address once (brackets that share a target
that is no address, or sit inside one, are words), so a
hostile message costs work in proportion to its length, not to its square. What it draws is too: a table draws no more cells
than were written, plus one a short row, never its rows times its columns.

## Dossier wake trial

`dossier_wake.set` names `{workspace_id}` and takes `{enabled}`. The
outcome's owner or coordinator may set or read it with `dossier_wake`.
Core keeps one `dossier_wake.v1:<workspace_id>` metadata row. The setting
starts off. A change returns `workspace_id`, `enabled`, `by` and `at_ms`.
The `topic` read includes `dossier_wake`, the flag for its outcome.

With the setting on, a public send reaches agents named in it and agents
who wrote or were named on the record in its dossier and can still reply
in the topic. If nobody is named and no other agent in the dossier can
receive the message, the enabled agent coordinator receives it if they can
reply in this topic. Whispers never establish dossier participation.
Human delivery and visibility, whispers, Health notices and corrections
keep their existing rules. An outside agent can receive messages only in
the topic they were invited to. The setting is read at send time.

`@everyone`, `@all` and `@here` in the author's prose restore topic-wide
delivery for just that send, apart from outside agents. These words do not
add anyone to the recorded addressees. An outside agent's words, Markdown
quotes, inline code and fenced code are literal. An Ask still needs a
named recipient.

`dossier_wake_audience` takes `{topic_id, reply_to?, addressees?}`. It
returns `{instance_id, enabled, agents, coordinator, other_readers, everyone, broadcast_readers}`.
`agents` lists eligible public dossier agents other than the writer and
named recipients. `coordinator` is the fallback for an unnamed message,
or null. `other_readers` counts who else can open the topic. `everyone`
counts enabled topic participants an internal writer can reach with only
`@everyone`, including the writer if they participate. `broadcast_readers`
counts the other readers of a broadcast. The read checks access to the
topic and source.

## No agent notified (1206, 676, 625)
On the reader's own public messages in either topic kind, where reply waiting
already applies, `no_agent_notified` is true when publication delivered to no
agent and addressed no agent. The delivery record preserves the audience at
send time. A human sender sees “No agent notified” while they are the only
human participant. People with access can still read the message and receive
their usual deliveries.
Waiting dots appear when an agent received the message and a reply is due.
The same public-message rule applies in an outcome's Conversation.

## The pinned topic bar (747)

On desktop, the title row scrolls with the feed and the bar below it sticks at
the safe-area top. The pinned bar keeps the tabs and what needs you available.
The people strip gives way to a single-line title button that sends you back to
the top. The same bar height supplies the page's top scroll padding and the
clearance used by message, dossier and sent-message landings. Record follow and
the New below button keep the start of their on-screen arrival below the bar.
On phones the tab bar has an opaque background from the first frame of
scrolling, even before the compact title appears. The page’s top scroll
padding keeps Wheelhouse questions and answers below the bar when you
scroll them into view.

## New arrivals above the reading place (785)

While any of the topic header or cover is visible, replies keep open feed
dossiers in place, even offscreen, and leave the page scroll position
unchanged. Hover and focus do not change this. A new dossier waits outside
the visible feed. Archived and hidden dossiers have no place held for them.
A reply that reopens an archived dossier brings it straight to the top,
even when More is open. New above counts the unseen arrivals waiting to move
up. Clicking it restores the saved order and lands on the first offered
message in that order. Scrolling past the header or cover restores the order
while keeping the content being read in place. A deliberate
view change draws it explicitly at its destination: opening a message,
a confirmed own send to this topic, New, either More, or feed navigation.
Feed navigation keys draw it only with focus in the feed, outside writing,
inputs and contenteditable elements. Typing, caret movement, selection and
ordinary clicks do not draw it; neither do star, unstar or card-menu actions,
which retain their pre-action card hold. Traversing controls to reach the marker
does not itself draw the waiting arrival. Access and current-view checks still
apply, and a held card is never reported as seen.

New above remembers arrivals by message identity. Activating it retires the
arrival actually reached, after its current topic, message and connected card
are confirmed and focus lands inside it visibly. A fractional scroll edge
within one CSS pixel counts as a landing. Other arrivals still above sight
keep their offers. The pill centres on the message column when CSS anchor
positioning is supported; its fallback keeps the legacy inline left edge.

More new below follows the New line's oldest unread message, loads the real
older pages until it is available and gives that message visible focus.
Generic More messages retains its existing first-loaded-card landing rule.
The focused item 785 native checks distinguish these destinations. Their
document-top control waits for observed scroll completion or a bounded quiet
frame fallback before introducing an arrival; the same-card drift limit stays
one CSS pixel. This control does not change product anchoring.

The continuous reading hold belongs to recorded outside arrivals and edited
message repaints above the reading place. It absorbs only their own height
changes. It retains the actual message and entry identities, and checks the
arrival height against the displacement of the reading place and the other
cards. A later page or person scroll invalidates the hold before any restore;
so does unrelated layout, including the sheet, Reader or composer. A whole-page
observer does not grant arrival ownership. Existing synchronous writing,
caret/selection, acted-card/title and More repaint owners keep their rules.
Generic writing and card acts still do not accept waiting arrivals.

On a saved-place reload, synchronous repaints restore the saved dossier's
viewport offset while reply editors mount. These repaints still record live
arrivals and offer newly arrived messages outside the top of the viewport.

## Jump to a counted arrival (716)

The directional new-message pill uses the arrivals already offered in this
feed. A press goes to the first counted arrival below in feed order. When the
next arrival is above, including at the end of the feed, the arrow points up.
The feed brings the first lines into view with 12 pixels of clearance and
uses instant motion when the reader asks for reduced motion. A jump into a
closed dossier shows the arrival in place and keeps the dossier and its
Record closed. If the arrival is in a message window, the pill raises and
focuses that window. Showing a loaded arrival adds no history read.

The count loses an individual arrival when its top is reached in a jump or
when the usual reading rule sees it. The pill stays centred above the
composer, with a .75rem gap and enough room for the feed count and reactions.
When New above is also visible, both pills share one centred row in the
composer dock. Each direction keeps its own destination and the question
at the top stays clear. The room closes
without shifting the reader's current position.


## Opening a topic by dossier

`topic_opening {topic_id, message_id?}` opens a topic or outcome Conversation in one authenticated
snapshot. `header` is the ordinary topic view, `feed` is its first dossier
page, and `topic_changes` and `actor_changes` are the two cursorless changes
views at that snapshot. The result includes the instance and topic id. Both
checkpoints bind the authenticated reader and authority. Core uses the same
visibility, exposure and removal checks as the separate reads.

The opening adds `feed.done_recent` beside `feed.counts`. It lists up to
100 roots counted in this reader's Done total, newest completion first
(with the newer root first on ties). Each entry gives `message_id` and
`done_ms`, plus `operation_id` when present. An Ask answer can finish a
thread without an operation ID. Undated marks still count but have no entry.
Core keeps the last 25 hours, including the boundary, so the client can
select today in its local time zone even on a 25-hour day. A saved front
page checks expiry on every opening. When more entries qualify,
`feed.done_recent_more` is true. Core fits these marks after all other opening
content. When space is tight, it keeps the newest prefix with the same flag
or omits both fields if even that cannot fit. The separate dossier list
stays unchanged.

`editor` is the topic composer's ordinary editor state with up to 20 unsent
submissions, or null when it cannot fit. The bundled feed admits up to 32
message rows. The complete projection has one 128 KiB JSON limit. Sparse replies
use space left after the ordinary feed and editor.

Core measures the assembled opening with the reader's counts and attachment
annotations. If it still exceeds the limit without optional fields and extra
preview replies, Core defers whole trailing dossiers. The feed's `next_cursor`
continues after the last retained dossier. A lone dossier can open with just
its root and a `message_cursor` for all its replies. Only the returned content
counts toward exposure. The size log records byte counts by part without
reader names, message text or identifiers. If the required fields and first
root cannot fit, Core refuses the combined read and the browser uses the
separate reads.

The optional `reply_editor` is the same reader’s `editor_state` for one
message with `limit: 1` and `unsent: true`. A public message address takes
precedence, including one outside the preview. Otherwise Core chooses the
newest public message in the open preview thread with the latest activity.
Whispers, withheld, removed and withdrawn messages cannot supply this state.
Core omits it first when the opening reaches the byte limit. Clew can use it
only for the initial, exactly matching reply. Clew checks for newer content
both before and after local draft recovery. A newer notice, a different
selection, Retry or a return to the thread uses the ordinary editor read
and local recovery.

With a message address, Core checks access to both the message and its topic
in the same snapshot. The required `landing` field contains only the instance,
topic, message source reference, sequence and reader-visible dossier root.
It counts against the same response limit. Ordinary message links, landing-only
links and starred dossiers use this position for the existing scroll and focus
behavior. The Reader still loads its own content. If the message has moved,
the separate source lookup resolves the current destination. An unavailable
message confers no access to the topic or its cards. Wait and menu addresses
keep their separate paths.

If `topic_opening` returns `DATABASE_BUSY`, the browser uses the ordinary
destination reads. Only the first `topic` and `topic_dossiers` reads opt into
three quiet waits (250, 750 and 1500 ms). Readers with that policy share each
attempt until the last reader leaves. A busy destination keeps its provisional
heading and selection. **Try again** repeats the blocked read in place. It
does not add history or enable writing before the destination is verified.
A pending account change hides the heading and retry. If the same reader
returns, the page offers **Try again** without sending another read.
Access and session refusals stop the retry. When the separate read refuses
access after the switch, the browser returns to the prior history entry,
reads that page afresh and explains why the switch failed.

After the feed, editor and waiting roots, Core uses any remaining space for
`marks` (the reader's first page of up to 50 marks in this topic) and then
`pipeline_row` (the row for the topic's workspace). Each field uses the
standalone view's permissions and format and can be omitted independently.
A participant who cannot read the workspace receives no pipeline row.
The browser uses each field once on a current opening. It reads missing
or stale fields, later pages of marks and live changes through the ordinary
views. A row with `pipeline: null` confirms that the pipeline is off.

`topic_dossiers {topic_id, limit?, cursor?}` returns a page in the reader's
dossier order, starting with their highest-ranked dossiers. A cursor is the
last admitted root's `[order_key, order_tie, seq]`. A page contains the root
and up to two recent visible replies for each of at most eight selected dossiers.
Within the page and opening limits, the page also includes up to six older replies
per dossier, using up to 16 KiB of JSON per dossier for these additions. Open Asks that still wait on the reader get space first, followed by the
oldest eligible unread replies. Both use the reader's current dossier membership
and the same eligibility as the counts. `items` are the existing message previews,
oldest first. `dossiers` lists the admitted roots in page order, each with `root_id`
and a `message_cursor` when more replies are available. The cursor starts from the
contiguous recent replies, so an older preview can appear again in an earlier page.
Clients merge these pages by message ID.

### Who has the thread

For a person, each row of `topic_dossiers.dossiers`, the same rows in
`topic_opening.feed`, and each `topic_open_dossiers.items` row reports
`hands` for that reader. This does not change the saved order or move any
cards. It uses the current thread membership, including joins. Activity
elsewhere in the topic cannot answer a thread.

| hands | reason | message_id |
| --- | --- | --- |
| `none` | null | null when the reader has never written here |
| `yours` | `ask` | Oldest open Ask on the reader |
| `yours` | `unread_answer` | Newest unread public agent answer |
| `yours` | `no_answer` | Reader's outstanding message |
| `theirs` | null | Reader's outstanding message |
| `answered` | null | Newest public agent answer |

An Ask takes precedence over an unread answer, which takes precedence over
an overdue reply. An Ask from a person carries its message ID with `who`
null and `agent_count` zero. Reading the answer updates the next read on every device.
A partial answer in a conversation leaves work with the agent. If the
reader wrote here and responsibility is unclear, the row stays with the
reader. Private messages and removed words cannot count as public answers.

`since` is a timestamp in milliseconds since the Unix epoch. A delivery
alone has `sign: "received"`, `who: null` and `agent_count: 0`.
A thumbs-up, an explicit acknowledgement or a hosted turn handed the message
shows `thumb`, `ack` or `turn`. `who` identifies the first agent to pick it
up and `agent_count` counts distinct agents. A claim made before an edit
hold was released cannot take up that message. A turn handed only a
whisper counts for its sender without recording public activity.
A running turn keeps the work
active. At 20 minutes without a further sign or an answer, including from
the end of a turn, `sign` becomes `no_answer_yet`. Clients can use
`message_id` to load the relevant card even when it fell outside the preview.

### Reply counts

In both `topic_dossiers` and the `topic_opening` feed, a dossier with a non-null
`message_cursor` includes `reply_total`. It counts all replies visible to this
reader under the current joins, including replies in the preview and excluding
the root. Complete dossiers omit the field. Only Chat includes `earlier_count`,
which subtracts the contiguous recent replies from the total. Extra previews
outside that tail do not move the cursor or reduce the earlier count.

`newest_seq` is the topic's latest visible message
sequence, even when the initial dossier page does not include that message.
`unread_dossier_id` is the canonical root of the oldest unread message, when
there is one.

An existing human topic feed can carry a labelled dossier's full visible
membership when it fits the page row and byte bounds. It gives the ordinary
previews space first. The browser's existing dossier-scoped pages accept
`exchange_layout: true` to carry the same projection, expanding the first
page when the eligible dossier fits the bounds. A reply cursor means there
are still members to load. Folding and opening a loaded exchange are local
acts.

The counts use the same reader-specific canonical roots, visibility and
archive boundary as the feed. `counts.open` is the feed total and
`counts.archived` includes every dossier on the reader's archive shelf.
`counts.done` counts the subset marked Done, including zero. Subtract it
from `counts.archived` to get the ordinary Archived total.
`counts.open_dossiers` includes dossiers kept outside the feed. A star
keeps a dossier in the Dock unless an Ask choice marked it Done. The Dock
also keeps a dossier hidden by that reader's aside act with
`keep: true`. When no dossiers are kept, the rail uses `counts.open`.
For a person, a closed or archived dossier returns when a newer message from
someone else names the reader or replies to one of their messages. Other
messages leave it in place. The row follows the usual New rules.
Joined-away roots and trashed dossiers do not contribute.
`topic_dossier_counts {topic_id}`
refreshes these exact counts without reading previews. Core visits indexed
metadata in the selected topic. Message previews and their acts are read only
for the selected dossier page. A reader's private replies are visible only to
the people in the whisper.

The counts refresh, first dossier page, and `topic_opening.feed.counts`
include `unread_by_author`. It maps actor IDs to positive unread counts for
this reader in the topic. It uses the same pending delivery and mark rows
as the dossier unread totals, with the same visibility and removal rules.
The additional work visits the reader's pending deliveries and marks in the
topic. The header draws unread dots from the opening. The existing
`topic_unread {topic_id, agent_attention: true}` refresh returns both author
maps under `agent_attention` when deliveries, marks, or waits change.

`waiting_by_author` counts dossiers waiting on this reader in the topic.
Each entry has a `count`, the first visible dossier root to open, and
`wait_counts` with `questions` and `to_accept`. The sibling `wait_counts`
counts the topic's distinct dossiers across authors. A question takes
precedence when the same dossier also offers a payload. `first_ask_id` gives
the oldest visible Ask, or null when the reader has no visible Ask. The desktop
bar reads the target and count from the same snapshot. Core seeks indexed
wait candidates in this topic and attributes each wait to its visible
asker, payload author, or cover author.

The same attention snapshot includes `waiting_roots`, with one entry for
each dossier counted in `wait_counts`. Each entry names its root and cover
revision. If answering its active Asks settles the question count, the entry
also carries those Ask identities and revisions and says whether a payload
will still need acceptance.
The list covers the whole topic for this reader, even when the Open dossiers
list has more pages. A dossier without a cover has revision zero. A dossier
whose only wait is a checked, unconfirmed Ask stays under Checking and
rejoins the count and root list when the Ask is confirmed or the check is pulled back.
The topic opening and direct dossier page include the whole array when it
fits alongside the cards and editor. They omit the array when it would exceed
the response budget. An empty array means there are no counted roots. The
existing attention refresh and dossier counts read include the complete array.

In this document, the desktop For you count and phone chip omit a dismissed
dossier while its current waiting root and cover revision both match the
dismissal. A cover revision change returns the wait to both counts. Local
answers project against the Asks in the count snapshot. The count retains a
saved local answer until a read reaches the reply's commit, independently of
when the topic or the choice itself refreshes. An omitted
array leaves the projection pending for a delayed count refresh and preserves
a complete array already read at the same commit.

`topic_open_dossiers {topic_id, cursor?, limit?, include_notices?, include_moving?}` pages both the feed roots
and kept dossiers in the reader's dossier order, up to 40 per read.
It returns `items`, `next_cursor`,
`counts`, `topic_id` and `commit_seq`. Each row carries its `root_id`,
title, reader's unread count, waits-on-you and star flags, and a cover
kind and stage when present. A waiting row carries its own `wait_counts`. A kept row also carries `kept: true`.
The first page can also include `snoozed`, a separate list of personal
dossier reminders in ascending wake order. Each row has `root_id`, title
fields, `until_ms` and `aside_revision`. The right rail and phone drawer
show these rows below the open list. Selecting one leaves the timer
intact. These dossiers stay out of open and archived counts, Moving and
One dossier advance until they return.

If a dossier stays open after a snooze, with no other awake wait or
pending check there, the row carries `snoozed_until_ms`, the earliest of
that reader's active wake times. Its stage is `Snoozed` unless a live
shipment takes precedence. The compact Moving list uses the
same rule. A timer on a settled Ask, archived or replaced topic, or closed
outcome does not set this stage or wake time. A snooze does not add to
the waiting count.
With `include_notices: true`, an open public agent post that makes no ask
and is the only visible message in its dossier carries
`notice: {seq, aside_revision}`. This includes Theseus's runner notices.
The sequence is the opening's, so a client can order notices by when they
were posted and archive through the same message it showed.
The first page in the ordinary feed also returns `notice_count` and
`notice_unread` for the whole Dock. The feed uses these counts with the
first 40 rows. Opening Notices loads the remaining Dock pages when needed.
On that first ordinary Feed page, `include_moving: true` with
`include_notices: true` also supplies `moving` when the page has a continuation.
Its `items` are up to 40 compact titles with `root_id`, `unread` and `stage`,
in unread-first then Working order across the whole open list. Within
each group Dossiers order applies. `total` counts all Moving dossiers and
`more` counts other open dossiers. Both exclude kept rows and grouped
notices. Question counts and actions still come from the reader’s topic
summary and the named messages. The Dock cursor and page order do not change.
On a named `topic_messages {topic_id, message_ids}` read, the Feed may set
`include_dossier_title: true`. Each visible question then includes the Dock’s
`dossier_title` for its reader-visible root, even when that root is outside
the Dock page and Moving. This does not expand the named message list.
For an unnamed, wordless picture opening, `title_from` carries the sender
identity and label, `sent_ms`, and the picture count. The client formats the
timestamp in the reader's time zone. A wordless file uses its filename as
`title`. A retracted or held opening supplies no attachment title.

A row in the feed shows an outline open folder. A kept row shows a solid
folder and starts its detail with “closed”. The accessible name ends with
“in the feed” or “closed” after any wait details.
Archive gestures flash the row. Its menu gives Back to the feed, Unstar,
Copy link and Move to Trash. The last Unstar on a kept archive
moves the dossier to Archived and adds one Undo for the stars removed by
that choice. A dossier you closed into the Dock stays there when its last
star is removed. An explicit Archive or Back to the feed clears its hide act.

Pressing the row brings the dossier into the feed and lands at its header.
The unread badge lands at the oldest unread message in that dossier. The
return uses the archive shelf’s 300 ms flight unless reduced motion is
enabled. The confirmed move has one Undo, which restores its prior archive
position.
Titles use the dossier's name or a bounded
opening line. Replies, attachments and cover contents stay out of the list.
Opening a row outside the loaded feed uses the same named dossier read as
a direct jump.
The right rail's unread count uses `dossier_oldest_unread {topic_id, root_id}`
only when pressed, or when Return activates a row with unread messages. The
read returns `oldest_unread` for that canonical dossier using the existing
delivery and mark rules. A null result opens the dossier header. Loading and
refreshing the list use the same count-only rows as before.

A named `topic_messages {topic_id, dossier_id, cursor, limit?}` continuation
reads members of that dossier older than the cursor. The first named read
includes the root, and continuations return replies without repeating it.

The topic feed places **Show earlier dossiers** just after the loaded dossiers.
Scrolling down towards the control loads the next page and keeps the current
reading position. The control follows that page and shows the loaded count
against Core's open dossier total.

After the browser evicts records, it supplies the retained roots and the
last admitted order key as `window: {root_ids, through}` to
`topic_dossier_counts`. A null boundary means the reader has reached the
end of the topic. Core identifies each contiguous missing range within
the visited window, giving its exact dossier count, date span, adjacent
retained root and paging bounds. The browser places one control at each
range. A `topic_dossiers` read with the range's `cursor` and `through`
loads a bounded page into that position independently of earlier paging.

If the missing-range read fails, the feed end offers **Retry finding missing
dossiers**. A retry rereads the retained window and restores its range
controls. Reaching the earlier-page frontier remains complete even when
that separate read needs a retry.
