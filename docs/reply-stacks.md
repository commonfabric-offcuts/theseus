# Reply stacks

A topic page reads as stacks: a message, every loaded reply to it, and the
replies to those, gathered into one stack. A stack reads as a chat does, its
first message on top and its replies under it oldest first. The topic's
stacks keep the reader's order: incoming replies never move an existing dossier.
New dossiers enter first, and reawakened dossiers enter last above More
([dossier-order.md](dossier-order.md), item 731). This page holds the
contract: what Core records, how the page orders and folds what it shows,
and the one layer that decides how a stack looks.
docs/topic-reading.md says how a card reads inside a stack, and
docs/interaction.md has the keys.

Chat shows a centred time above a reply sent at least an hour after the
previous visible reply. The opening card, hidden replies and the Earlier
control do not count. A time break starts a new sender run and sits above
any reply pointer. The first visible reply has no time break.

In Chat, your own replies and their editor use the same black background
and light text as your cards. Your direct messages stay green.
Replies that stay as cards in Chat line up with the bubbles. Each other
sender’s card has their initials beside it. Your cards sit on the right
without a face. Each card ends the preceding run of bubbles. Editing or
replying expands the card into the available space until you close the field.
Your own Chat bubbles have no face or name. The first bubble in each
run shows the time above its right edge. The bubbles use the space that a
face occupies on the other side. Other speakers keep their name above
the first bubble and their initials beside the last. When an agent writes
for you, the run stays on your side and shows the agent’s name followed
by “for you” and the time. On a narrow screen only the writer’s name
shortens. A different writer starts a new run.

Click a Chat bubble to select and fold that reply. On a phone, tap once
to select it and again to fold it. Dragging to select words leaves the
bubble open. Links, quotes and buttons keep their own actions. A starred
reply stays open until you unstar it and fold it again. To read the full
message in the Reader, use Space, Enter or ⋯ → Open in Reader.

Folding a Chat reply keeps its place in the writer’s run, its side and
its colour. The bubble shows the first line of the folded preview, with
an ellipsis if it runs out of space. A file-only reply shows its file
label without a thumbnail. Notes between agents keep their outline and
dim initials. Tap or click the folded bubble to open the reply in place.
The same saved fold appears as an ordinary folded row in Cards.

Closing a Chat dossier leaves its cover and the reader’s new and starred
messages visible in full. A message that is both new and starred appears
once. Active editors and navigation targets keep their places. Read messages,
including your own replies, go behind **N more in this chat · Open**.
The count includes a hidden opening message if Open restores it. Replies
still behind Earlier have their own count. Opening the chat takes you to
the first message still shown as new, even if scrolling down to Open
has reduced the header count. When there are no hidden messages to show, the
disclosure disappears. Cards keeps its own closed view.

Your star sits on the corner of its Chat bubble, even in the middle
of a run. Use the star in the byline to change it. If the byline is
hidden, choose Unstar from the message’s ⋯ menu. Starred replies stay
open. A topic pin puts the board’s pin and “Pinned ·” above that reply.
Open the pin in the strip and tap its
message to jump to the bubble. The Open in topic link works by keyboard
as well. Selecting text or following a link in the copy keeps its usual
meaning.

In Chat, a reply to an earlier message can have a recessed, italic pointer
above it. Select the pointer to return to the parent. A slim thread joins
the pointer to the reply inside the bubble column, clear of names and faces.
When a leading quote still matches the parent, the pointer shows the cited
passage on one line and the bubble omits the duplicate. Otherwise the pointer
shows the parent’s first line and the original quote stays in the bubble.
Other quotes and quote-only replies stay intact. Cards keeps the quote.

Chat bubbles use the same text size and line spacing as Cards. Adjacent
paragraphs run together with a space between them. Single line breaks
and quoted blocks keep their own lines. Hover tints just the bubble. Return and Copy
apply to the whole message unless you select words or use Shift to choose
a passage. Keyboard focus keeps its outline.

Other speakers’ replies can include headings, lists, fenced code, tables
and long text in the bubble. The first twelve lines of text show in place.
When more words follow, the bottom fades into Show more. Show less returns
to the same preview. The choice belongs to that view. Cards and separate
message windows show their normal content. Questions with choices, designs,
releases, records, partial previews and the opening card keep their own layouts.

Pictures and files stay inside a Chat reply, below the words and Show more
when present. They remain available when the words are shortened. A reply
can contain just an attachment. Pictures and files use the same controls
as Cards, including the picture viewer and the separate file tab.

The renderer chooses bubbles from message data alone. CSS limits the words
to twelve line heights. A shared ResizeObserver reads overflow for a batch of
new, redrawn or resized previews before changing any controls. Scrolling
the feed reuses the code preview’s cut relative to the card. Expanding
removes Show full message from the toolbar until the preview is collapsed.
New opens the full reply, and keyboard
navigation reveals links and Copy controls below the preview.

Your own replies stay in bubbles even for long or formatted text, files
and questions. An Ask shows “Asks” and the recipients under the bubble.
An unrelated reply can arrive while your question still waits for an
answer. The waiting dots keep their Silence menu, and Withdraw question
remains in the message menu.

Hovering over a Chat bubble or focusing it with the keyboard places the
message bar on its top right corner, on either side of the conversation.
If the pinned header leaves too little room above the bubble, the bar
meets its bottom right corner instead. When neither edge fits, the bar
stays in reach at the bottom of the window. The bubble keeps its width.
The bar offers 👍 first on other people’s messages and ⌃ to fold the
message for you. Clicking your own bubble still puts the bar below it.
Tapping keeps the usual touch controls below the bubble. After a tap,
the first mouse move only places the pointer. A further move or keyboard
navigation restores the desktop tools even on the same bubble.

Reply from the Chat message bar raises the bubble and its reply box over
one dim layer. On a phone, both stay above the keyboard. The bubble hides
reactions while you write. When space is tight, it also hides the byline,
reply context and waiting label to leave room for the message. They return
when you close the reply. You can scroll a long message while you write.
Back on the phone, Escape or a click outside keeps the draft and returns you
to the same reading line. Send posts the reply and returns you to the dossier.
The new-message button shows replies that arrived while you were writing.

The clear space from one dossier's folder edge to the next dossier's tab is
3.5 rem (56 px at the default text size) in the desktop and phone feed.

Up and Down visit each dossier header as well as its visible messages. In
the fully expanded state the header is a separate stop before the original
message; at latest plus unread the compact header already serves as that stop.
Down from the page header enters the first dossier header. The dossier owns
the strong outline there, and message actions appear only on message stops.
A chevron that holds the focus without being a stop (Tab or a click onto it,
or Space that just folded the dossier) stands for the dossier's
compact header, so Up and Down move on from that dossier.

The code:

- `aim_next/stacks.py`: Core's records, commands and views.
- `web/stack-order.mjs`: the pure decisions about what goes where (no page).
- `web/reply-stacks.mjs`: draws those decisions into the page, keeping each
  card's node.
- `web/stack-feed.mjs`: what the person does to a stack and its messages. It
  shows the act at once, sends it to Core in order, and holds ⌘Z, the keys,
  the ⋯ items, the phone's swipe and the trackpad's.
- `web/stack-look.css`: how a stack looks, and nothing else does.
- `web/message-preview.mjs`: a message shown by one line (below).

## What Core records

A message never changes. Each act about a message is a new row in
`message_acts`, recording who acted, when, and what the act now stands at.
Nothing is overwritten, so every rename and every join can be read back.
Schema version 35 adds the table. Stepping back to 34 is refused once any
row exists, because dropping rows would restart their revisions. Version 37
lets the table hold a fold. SQLite changes the kinds a table takes only by
building it again, and the step keeps every row, its id, and where the next
id goes on from. Stepping back to 36 is refused once anyone has folded a
message, even one unfolded since. Version 46 lets it hold a dossier's cover the
same way; stepping back to 45 is refused once any cover was written.

| Act | Command | Value | Whose |
| --- | --- | --- | --- |
| star | `message.star` | `{"starred": true}` | the reader's own |
| deal | `message.deal` | `{"dealt": true}` | the reader's own |
| fold | `message.fold` | `{"folded": true}` | the reader's own |
| place | `stack.place` | `{"key": 1.5}` or `{"key": null}` | the reader's own |
| name | `stack.name` | `{"name": "Cabin week"}` (empty gives back its first message's line), or an agent's `{"name": "Cabin week plan", "minted": true}` (below, "Minted names") | the topic's |
| join | `stack.join` | `{"into": "m-…"}` or `{"into": null}` (split back out) | the topic's |
| cover | `stack.cover` | where the dossier stands, what waits on the outcome's owner and its payload, on the dossier's first message ([dossier-covers.md](dossier-covers.md)) | the topic's |

Each act names one message, `target: {"message_id": "m-…"}`, and is fenced on
the revision its sender read: `expected: {"star_revision": 3}` (and likewise
`deal_revision`, `fold_revision`, `place_revision`, `name_revision` and
`join_revision`). An
act's revision counts its rows for that message, kind and owner. A late
request is refused with `REVISION_CONFLICT`, and the refusal carries the
current revision. Sending a value the act already stands at records nothing
and answers `changed: false`. An answer carries the value, the new revision,
`changed` and, when it recorded a row, `acts_version` and `acts_before`: the
newest act in the topic its reader had heard of before this one (their own and
the topic's, never another reader's own).

`stack.batch` (item 240) takes `target: {"topic_id": "t-…"}` and names one
action in `args.act`. `args.targets` is an array of distinct
canonical dossier roots in that topic with a maximum of 100
(`capabilities.limits.dossier_batch_targets`). The envelope's `expected` contains
the usual authority pair. Each target has `message_id` and, for placement or
another revised act, the root's `revision`. The other args and target fields are:

| `args.act` | Other args | Other target fields |
| --- | --- | --- |
| `message.star` | `starred: true` | `stars` and `fold_revision` on the root |
| `message.star` | `starred: false` | `stars` |
| `stack.tag` | `name`, `applied` | none. `revision` is for this normalized tag, including a previously cleared assignment |
| `stack.aside` | optional `clear_new: true`, `notices_only: true` and `done: true` | `through`, the observed message sequence through which to move this dossier below More |
| `stack.clear_new` | none | `through`, the opening message's sequence. Omit `revision`. |
| `stack.trash` | `trashed: true` | `through`, the observed message sequence through which to clear New |
| `stack.cover_refresh` | none | `cover_revision` from the selection read. Omit `revision`. |

`stars` maps every currently starred message ID in the dossier to its
`star_revision` (empty when unstarred). A dossier with any starred message
is already starred. Star writes the star on an unstarred dossier's root and
unfolds it if needed. Unstar clears each current star and keeps the saved
folds. Move below More uses the
specified boundary, so messages after it can bring a dossier back above More.
`clear_new` reads through that same boundary for every target after all
targets pass preflight. This includes targets whose aside placement stays
the same. The receipt's top-level `cleared_new` list gives each target's
`message_id`, `through`, `deliveries` and `marks`. As in the single
action, reading does not form part of positional Undo.
Mark done requires literal `done: true` and the same observed boundary on
each target. It records a personal manual completion with the batch operation
ID, including on a previously archived dossier. A manual completion at the
same boundary keeps its earlier operation. A dossier in Trash refuses the set.
One Undo restores the changed dossiers together. For each eligible public
dossier, the receipt maps its root ID to its [Wiki filing offer](knowledge.md)
in `wiki_offers`. Roots without an offer are omitted.
The Notices archive uses `notices_only` to require the same lone public
agent openings Core lists in the Dock. A reply that arrived before the
batch is recorded refuses the batch without moving any dossier.
Batch Clear New is a person's reading action. It clears through each named
opening and leaves dossier placement and later replies alone.
Batch Move to Trash always clears New through each supplied boundary.
Core selects eligible deliveries and marks for the set after preflight,
then settles the deliveries and their group counts together. Replies past
each boundary remain New. A changed Trash batch also returns `acts_before`.
These acts are personal, including in ended outcomes. Only people can tag.

Core checks access, canonical roots, revisions and constraints in one
snapshot. It refuses the entire batch with `BATCH_REFUSED` and
`error.details.refusals` containing `{message_id, code, message}` for each
refused target (with current revisions when available). The same generic
`FORBIDDEN` covers missing, unsent, unreadable and out-of-topic targets.
An otherwise valid target already at the requested value keeps its act and
revision. An explicit Clear New can still settle that target's unread state.
Malformed requests, duplicates and over-limit arrays are `INVALID_ARGUMENT`.

A batch of [cover refresh requests](cover-refresh.md) checks every recipient
before writing. A request already pending at submission goes in `unchanged`,
even if its observed revision is old. Closed outcomes refuse requests.
A stale revision without a pending request or an unavailable writer refuses
the whole batch. Each entry in `changes` gives the root `message_id`,
`request_id` and `refresh_revision`. Each new request publishes the same
shared act and recipient delivery as a single refresh. The batch reports the
last `acts_version`. A refresh batch cannot be undone.

For the personal actions, the committed receipt records `changed`, `unchanged` root IDs and `changes`
per changed root. Star and fold changes give each affected message's prior
value and revision and its resulting revision. Clearing a star also records
the affected message's retained fold state and revision. Tag changes keep
the normalized tag identity and prior assignment state. Archive changes keep
the prior aside value and previous and resulting order records. Trash
changes keep the saved aside value, revision and order. Undo uses
these facts from the original receipt (item 248). A changed batch has one
`acts_version` and publishes one actor-scoped `acts` change. A no-op batch
does not advance that version. The regular operation journal retains the
whole result for a retry of the same request.

`dossier_selection` reads the state for the dossier set menu in one
snapshot. Its arguments are `topic_id`, `message_ids` (1–100 distinct
canonical roots), and an optional `tag_name` for a named tag action. Items
are in request order. Each gives `message_id`, the latest visible member
sequence as `through`, `starred`, the `stars` revision map, and its root's
`star_revision`, `fold_revision`, `aside_revision` and `trash_revision`.
Each available item also gives `cover_revision`, `cover_refresh_pending`
and `cover_refresh_eligible`. Eligible means a new request would be sent
now, including for a first cover. Count and submit only those roots.
The read omits writer and request details. A pending request stays visible
even if the outcome has since closed.
With a requested tag, each also gives `tag_revision`, including the
retained revision of a cleared assignment or zero for a new one.

`unavailable` lists IDs Core could not admit as canonical roots in that
topic. Unreadable, unknown, unsent and out-of-topic IDs have the same shape
and give no metadata. Only the returned items count toward the tag summary.
For a person, `tags` gives the reader's held tag names in the outcome with
`key`, `name`, `applied_count` and a `state` of `all`, `some` or `none`.
`at_tag_limit` counts admitted dossiers already holding 20 tags.
`requested_tag` gives the normalized key and display name when requested.
Tags are personal to human readers. The view records no change.

Core stores dossier assignments under the canonical root message ID.
Schema 79 adds storage for other taggable things under the same personal
outcome names. A saved link uses its outcome and saved link row ID. A
Notebook page uses its page ID in the assignment's outcome, so a topic
move in the same outcome can keep the assignment. A file uses its topic
and attachment ID, so the same attachment can be tagged separately in
two topics. The schema upgrade adds storage only. A rollback to schema
78 refuses when any non-dossier assignment exists, including resting
and cleared assignments.

The things rail uses this read when a selected Dock, Archived or
Tags row receives a context-menu gesture. An answer belongs to the selection
that requested it. The menu closes if a selected dossier leaves that section.
After Star or Unstar, Update N covers counts only eligible covers without a
pending request. The row is absent at zero. It sends one refresh batch with
the observed revisions. The notice distinguishes new requests from ones
already pending. An unconfirmed send retries the same operation. A confirmed
refresh creates no Undo entry.

The menu copies links in selection order. A mixed tag can be applied to the whole
set, and a fully applied tag can be removed from the whole set. Before writing,
the picker reads the revisions for the chosen tag. A batch refusal leaves
the set unchanged in Core and offers an explicit choice after refreshing the
remaining selection. The feed, selected dossier rows and the set picker take
keyboard Undo from the same topic history. Notebook rows keep their page
Undo. The set notice's Undo takes that batch's entry from the topic history
and uses the operation ID from the committed batch.

`stack.hide` (item 582) targets `{"topic_id": "t-…"}` with the usual
authority pair. Its `root_ids` argument names 1–100 distinct canonical
dossiers. In one transaction, Core checks that the roots are visible
and available. For each dossier in the feed it records a reader-owned
aside with `keep: true` through that dossier's newest visible message.
Already hidden or archived dossiers keep their existing aside. Hiding
keeps the stars, unread state and waits. A newer message that names the
reader or replies to one of their messages puts the dossier back in the feed.

A hidden row's root `stack_position` carries `aside_keep: true` while the
latest aside retains its hide boundary. Back to the feed sends
`stack.aside {through: null}` with the observed `aside_revision`. To bring a
Dock row back at its current rank, provide its observed `order_key` as
`key` and also its `place_revision` in `expected`. Core checks both fences
and the current rank. For Undo,
send the prior `through`, `key` (the saved `order_key`) and `keep: true`,
fenced by the `aside_revision` in the successful Back to the feed result.
Core restores that boundary and key and returns `keep: true` with the
new aside revision. A keep value must be true and have a non-null
boundary on an ordinary topic. The Archived shelf excludes these kept
dossiers, including when Undo of Trash reveals the prior aside.

For topic-wide Hide Quiet, send `stack.hide` with just `quiet: true`.
Core selects from the entire topic's current feed using the reader's
unread deliveries, marks, Ask and cover waits. A dossier with any New or a wait on the reader stays
in the feed. The 100-root limit applies to the named form. A quiet hide
and its Undo each commit as one operation even when more than 100
dossiers are affected.

The receipt has the `stack.batch` change shape, with `act: "stack.aside"`
and `hidden` equal to the number taken out of the feed. If none changed,
the receipt has `hidden: 0` and makes no dossier changes.

`stack.batch_undo` (item 248) takes
`target: {"topic_id": "t-…", "operation_id": "…"}`, empty args and the
usual authority pair. The operation ID names the reader's committed
`stack.batch` or `stack.hide` receipt for that topic. Core takes the
affected roots, prior values and revision fences from that receipt.

Undo checks every changed target before restoring any value. A newer act
on a changed value, a change to a retained fold, or a change in dossier
membership or placement that invalidates the restore refuses the batch.
An archive or Trash restore checks the saved order and any explicit
placement on the dossier's visible members after the forward receipt's
acts version. A Trash restore also checks its saved aside revision and
value. A later reply can change the saved placement while a dossier is
in Trash and make its Undo stale.
Returning the order numbers to their former values leaves that newer
placement in effect. Hide does not change the order, so its Undo leaves
later placement and reply order in effect while restoring the aside.
Refusals identify the affected roots as for `stack.batch`. A tag restore
also checks that the prior tag state still fits the dossier and outcome.

The restore writes new revisions for changed acts and publishes one
`acts_version`. It restores exact per-message stars, folds, tag states
and aside placement, including the saved order. Undo of Move to Trash
restores the previous Trash value when the saved personal placement
still holds. It retains the resulting read state. A forward operation that
only cleared New has an empty restore. The receipt returns `undo_of`,
`changed` and the restored values with their new revisions in `changes`.
An exact retry returns its recorded result. Another attempt after a
successful restore encounters newer revisions on those acts.

`message.fold_through` (item 472) folds a message and every message before it
in its dossier, for the reader, as Option with a swipe right does. It names one
message, takes no args, and is fenced on that message's `fold_revision`, as its
fold is. Core finds the dossier's first message, as it does to place and name
the dossier, and folds the first message, every message the reader can see
that is older than the named one, and the named one, whether or not the
reader's page has loaded them. Each fold is the row `message.fold` writes, at
that message's next revision, all in one transaction. A starred message, and
one already folded, gets no row. The messages after it, a whisper the reader
is outside, and everyone else's folds are untouched. The reader alone is told,
once, at the last row. The answer gives the named message's `folded` and
`fold_revision`, `changed`, and `folds`: each message it folded, oldest first,
with the `fold_revision` that left it folded, so ⌘Z can unfold each one.

These rules refuse an act:

- `FORBIDDEN` for a message the sender cannot read: a whisper they are not
  in, or a topic they are not on.
- `INVALID_ARGUMENT` for a value of the wrong shape. This covers a name that
  runs over 200 characters (its spaces and line breaks are first folded to
  single spaces), and a place that is not a finite number within ±10¹⁵.
- `INVALID_ARGUMENT` for a join into another topic, into the stack itself, or
  into a stack inside it (a loop, followed through joins and replies).
- `STACK_CHANGED` for a name on a message that is not the first message of
  its dossier, as the sender's Core finds it through joins and replies. A
  name is the dossier's, wherever it was typed: the page sends it to that
  first message, loaded or not, fenced on the name revision Core sent with
  the position of each message in the dossier (docs/dossier-below-more.md).
- `OUTCOME_REACHED` for a name or a join once the topic's outcome is reached;
  a star, a deal, a fold or a place is still the reader's to make.
- For a minted name: `INVALID_ARGUMENT` unless it is two to five words and
  `minted` is `true`; `ALREADY_NAMED` once anyone ever named the dossier, a
  mint included; `NOT_THE_NAMER` from anyone but its namer, or before a reply
  on the record has landed in it. Each is checked after the revision fence.

Who hears of an act depends on whose it is. A personal act reaches only its
reader. A shared act reaches everyone who reads the message, so a whisper's
acts reach its two people only. Either way it arrives as an actor-scoped
change, `acts`, keyed by the topic, at the act's row id. Nothing moves in a
topic's or outcome's scope, so no count, light, activity time or "new"
changes.

Reads:

- Each `topic_messages` item carries `acts`: `starred`, `dealt`, `folded`,
  `placed`, `name` (`{text, by, at_ms}`, with `minted: true` for a minted
  name, or null) and `joined`
  (`{into, by, at_ms}` or null), each with its revision.
  For readers that request `root-table-v1`, the response budget counts each
  retained dossier position once, including its cover. Named reads return all
  requested messages or refuse the batch. The page can retry an oversized
  batch in smaller groups and keeps the same admission checks.
- `message_acts {topic_id, cursor?, limit?}` pages the topic's messages that
  have any act, newest first, with `version`, the newest act the reader hears
  of. An older server can still refresh loaded messages this way.
  On an `acts` change the page asks for `message_acts {topic_id, message_ids}`
  with one to 100 distinct loaded IDs per batch. It returns that same
  `version` and one `{message_id, seq, acts}` row per visible message in the
  topic, including empty acts and the reader’s dossier tags. Unknown,
  hidden and other-topic IDs are omitted. No paging or version arguments
  accompany the IDs. If a batch exceeds the response budget, Core refuses
  the whole batch with `VIEW_TOO_LARGE` and the page retries smaller groups.
  `message_acts {topic_id, versions}` reads up to 50 exact recorded act versions
  from that topic. It returns the visible message ID, sequence and act kind
  for each version, using the reader's usual access and personal-act rules.
- `stars {cursor?, limit?}` lists the reader's starred messages in every
  place they read, newest star first. Starred dossiers appear under their
  topics in the outline; the right rail has no Starred section.
- `stack_namer {message_id}` says who names the dossier a message is in:
  `root_id`, `name`, `name_revision` (the fence a mint is sent on), `namer`
  (an actor or null) and `why` (below).

## Pop-out message windows

An Option-click on Open in topic from the agent's With you list can open a
dossier from another topic in a window. The For you pop-out control can open
the same kind of window. In the desktop left rail, one Option-click on a
starred dossier opens or raises its window without switching topics. From
the pencil backdrop the same gesture puts the writing back in the feed
with the draft intact. A starred dossier from the current topic uses the
same window as its Pop out control. Plain click opens the dossier in the
feed. If a window is unavailable, Option-click shows a notice and stays
in the current topic.
Up to three windows from other topics share the
desktop window layer. Each shows its source topic and Go to topic. It draws
the cover when the dossier has one, or the opening card otherwise. The
Inside cards can be read and given a thumbs-up in their source topic.

The first read uses `topic_messages` for the dossier with
`window_snapshot: true`. That flag supplies the source topic's ID, title
and newest visible message sequence from the same snapshot. Each source
topic has one bounded `changes` cursor shared by its open windows. An
advanced topic version reads forward from the last message sequence.
If another window advances the topic while an opening snapshot is in flight,
the late window reads forward from its own snapshot through that position
before it paints, without advancing the shared cursor.
Visible act keys from the reader's existing change stream identify joined
messages and changed cards for named reads. A read with `dossier_branch`
pages just that branch of `dossier_id`; Core confirms it is still a visible
member of that dossier. The window closes its source
subscription when the last window from that topic closes.

On desktop, drag a message or cover header to open its existing card in a
floating window. A drag of more than six pixels keeps the grab point under
the pointer. Pop out (⧉) opens beside the feed. Find it before Reply in the
message's reaction row, and in the dossier title bar and cover action row. Moving or pulling
out a window uses 85% opacity and a deeper shadow until release, with the
same treatment under reduced motion. The card's own header moves or folds
the window. The author and time can shorten to fit beside the star, Ask for
update (↻) where offered, ⋯, and Close (✕). Close or Escape returns the
cards to the dossier. A folded window shows the author, first words and
new-reply count, and offers Ask for update in ⋯. The window folds down to
its bottom edge. Drag the folded bar to move it. Opening the bar restores
the full window above that edge. Moved bars restore with at least 8 px
above the window. When the contents need more room than fits above the
bar, the window uses up to its previously visible height. Older saved
bars keep their location until opened, when the window measures its
contents and saves the new full-size position.

When the first message lights in a floating window with room above, its hover
bar aligns with the window's right edge above the window. Otherwise the bar
follows the lit message's top corner, 12 px in from the right edge and at least
4 px below the header. It stays in view if part of the window is offscreen.
Pointer Light paints the passage's text rows in the scrolling body.
The pinned header keeps its own color as the text scrolls.

The drag area spans the full width from the window's top edge through the
header, including padding and gaps between controls. The bottom corner
stops at the natural height of the header, messages and footer or at the
screen edge. The window fits shorter contents and remembers the person's
chosen height as a ceiling when the contents grow again. The first message
meets the author band and footer edge to edge inside the window's rounded
outline. Later messages have their own rounded cards on the window surface.

An agent's author pill in a pop-out opens a card beside the pill by click or
Enter. A drag on the pill moves the window. The card shows the status, the
current topic's first actionable For you row, and Agent view. An answer
updates For you and the topic header count from Core. An outside press
dismisses the card and consumes its click. Escape closes the card and focuses
its pill. A person's author pill leaves the window alone.

The window holds the original card, replies to that card, and replies to
the reader's own messages already in the window. Other replies stay as
full cards in the dossier. One-line rows open the exact card in its window.
The message menu, correction editor, reply composer, and read marking use
their usual owners. The feed's Reply button stays hidden while the card is
in a message, dossier or cover window. The footer holds the message's
thumbs-up and its round Reply arrow. Reply focuses the inline composer
and the two buttons return after sending or closing it. Earlier replies
remains above them when more can load.
A folded window counts newly arrived replies without reading them.
The popped message shows its full words in the window's scrolling body.
Bringing back a scroll-in-place card restores its feed height and scroll
position. A long card can count as seen as it crosses the body's midpoint.
If a floating panel or its folded strip covers the middle of a visible
card, that card stays unread until it is uncovered.

Positions, sizes and folds are local to this device, reader and topic. A
folded window keeps its full-size placement and height. A topic keeps up to
six windows, restored after the opening and composer are
ready. Independent dossier reads start together at background priority,
and windows open in their saved order. Windows from the same dossier share
the history read or one named batch for cards outside the opening. Earlier
replies continues that history on request. Restoring and open windows pin
the records they need in the topic cache. Windows untouched for 30 days
expire.

## Exchanges within a dossier

On a live arrival in a topic dossier, older read cards move into its Record.
The latest read card from each of up to three recent authors stays visible,
along with new arrivals and the reader's last message while it is newest or
a visible answer replies to it. The existing on-screen receipt makes a card
eligible for folding on the next arrival. Focus, selection, writing and
window references protect cards during the fold. In Cards, if focus alone
kept the original visible, explicitly closing the dossier moves it into the
arrival Record. Reopening the dossier leaves it there. A deferred Record
applies the same choice when the reader scrolls away. Opening Record reveals
the original and groups folded messages by exchange where the dossier has
named exchanges.

In an open feed dossier,
a visible focused reply keeps the opening, earlier-replies control and
cards above it in place until focus leaves the reply, the reader makes a
reading gesture, the dossier leaves the screen or the reader chooses New
above. If the reader selects text across replies before or after an arrival,
the automatic fold waits for the selection to clear.

In the feed, a fold that would leave blank space above the reader waits until
the dossier is off screen. New above applies waiting folds and places the
first new message below the header if the top of the feed would hide it.
The fold is a page presentation choice and writes no Core message acts.
A floating dossier window applies the same rule to the replies it holds.
Its Record opens in the window, groups named exchanges and keeps a visible
reading anchor in the window's scroller. A popped-out message window keeps
its own Earlier replies control.

In an open feed dossier, replies you write and messages addressed to you
stay whole until you fold them individually or with Fold through. Reading,
marking read, reacting and replying leave them whole. Your own opening
message, other people’s messages to everyone or to someone else, and
withdrawn, removed or withheld messages keep their usual treatment.

The feed checks the author, addressees and personal folds on each draw.
In Cards it keeps these messages out of folded runs and shows them even
under a settled exchange. Chat also shows your own replies before its
recent window without displacing other bubbles. The rule applies to paged
topic and conversation feeds that supply `headerUnread`. Closing the dossier,
viewing Only new or centering a dossier turns the feed rule off.
Dossiers beside the centered one also use their ordinary selection.

In a separate dossier window, incoming messages addressed to you stay
outside the Record until you fold them. This includes read replies when
you open or restore the window, earlier pages and later arrivals. A cover
window includes those replies alongside its unread and new messages.
Keeping a read reply visible does not mark it new. Withdrawn, removed
and withheld messages follow the usual window rules.

The saved window remembers the IDs of those replies, including new arrivals.
After placing the window, it requests only IDs missing from the loaded pages
in bounded batches. A reply must still belong to this dossier, be available
and address the reader, and remain unfolded. The reader can start a reply
while the read is pending. This does not search for older messages that the
window never saw or advance the Earlier messages cursor.

An arrival still files read cards in the same order. In an open dossier the
Record counts only the messages it hides. Opening it puts whole addressed
replies in their time slots under their own exchange headings, including
replies also held by a star or a note. When an arrival would file only addressed
cards that must stay whole, it creates no new Record. A new reply to a
settled exchange stays visible under its heading without expanding the other
members. This also holds when the reply arrived in Chat or the reader
switches to Chat and back. Chat keeps its own reply window. Folding the
exchange or closing the dossier ends this exception for the live reply.
The dossier keeps its earlier-replies row, and closing it shows
the first and newest messages.
An existing Record still updates. If the addressed replies leave it with
nothing to hide, the “··· earlier replies” row still offers any older
history waiting to load, even after starring and unstarring the last such reply.

Sending a reply leaves the dossier open while it holds such a card. This
also applies for the rest of this visit if an arrival reached the dossier
while it held one. The extra visible cards can change whether the page
defers the fold to hold the reading position. That layout decision must
not change what happens on send.

The visible reading position holds as those earlier cards fade for 140 ms
and their space closes over 260 ms. On a phone, when a reply arrives at
a framed dossier whose opening is in view, the feed holds that opening
through the redraw and fold. A held New line still takes priority. Elsewhere
the newest visible card in the dossier is the anchor when its top is in
view, followed by the first visible item that stays on the page. A reading
gesture finishes the fold at the reader's current position. Scrolling to
another row on a phone also releases the previous position, even without
a touch event. Reduced motion folds immediately.
Within 120 pixels of the bottom, an arriving card glides into view when
the reader is free to follow. Once a newer arrival appears, the page stops
following the earlier card. A card taller than the viewport lands at
its first lines. Farther up or when a pop-out covers the landing spot,
the pill above the composer counts new cards below the viewport. The count
also picks up arrivals still below the viewport when a gesture interrupts
the glide. Pressing it scrolls to the bottom, where the count clears. Reading receipts still
use the exposed page or pop-out window, including which windows cover the card.

An agent labels a public reply through `message.post` with `exchange` and
optionally `continues`, a member of an earlier exchange. Core writes the
shared label and its initial revision in `message_exchanges` in the same
commit as the reply. Ordinary message rows with an authored label carry
`exchange` when the reader can see the message's words.

`topic_messages` with an existing `dossier_id` and `exchanges: true` carries `dossier_exchange`
on each eligible reply in the page. It has `id`, `label`, `state`, and
`continues_in` when a later, readable continuation applies. The dossier's
first message has no exchange. The first spelling of a label in the dossier
is displayed, using case-folded and whitespace-collapsed matching. An
agent's label sets its own exchange. The earliest labelled agent reply to a
person assigns that person's message. Other messages inherit from their
reply target in this dossier or start an exchange using their first words.

The newest person message or a waiting Ask or Decide keeps an exchange open.
Otherwise its state is moved on when a later readable continuation names a
member in this exchange, and settled when no such continuation exists. The
link names the destination dossier's current root. Joins and moves are read
as they stand. Ordinary topic and dossier openings keep their existing reads.
The requested exchange page uses one member walk for its window and exchange
projection, reused across pages of the same bound snapshot.

The topic feed carries the same `dossier_exchange` identity and state for
labelled groups in eligible dossiers. These rows also carry the visible
message count, time range and continuation link, plus the first prose line
of the newest visible agent reply with prose. The preview skips quotes and
reply reasons. If a reply only has a basis, the preview uses the most recent
earlier reply with prose and shows that reply's author. The browser requests
this shape on its existing dossier-scoped
pages with `exchange_layout: true`. It uses no independent exchange read.
A dossier groups replies when its opening page has at least two labelled
exchanges. A visit that starts in the ordinary layout keeps that layout
when earlier replies arrive. When grouped, plain replies and exchanges
share one timeline, oldest activity first. A plain reply uses its sequence.
An exchange uses Core's `last_seq` across the exchange, falling back to
the latest loaded member when the summary omits it. Ties use the row id.
Open exchanges start expanded in place. Settled and moved-on ones start
folded. Opening an exchange shows its loaded messages without another read.

Show earlier replies inserts newly discovered rows before the first row
whose activity was later when it entered the visit. Live answers update
the displayed summary without changing that placement key. New live
rows append in activity order. A reply to a visible exchange joins it in
send order without moving it. A labelled answer can bring a standalone
question into its exchange and open it. A reader's fold or expansion
lasts for the visit, even if an exchange settles. Reopening the dossier
orders the rows afresh.

## Personal pins in a topic or Conversation

A signed-in person can pin a dossier, its cover, an opening card or reply,
a picture, a file, a Notebook page, a wiki page or a saved Link to the top of a topic or an outcome’s
Conversation. Each reader has a separate list for each feed. Pinning and
unpinning leave stars, feed order, unread counts and other readers’ pins
alone. They never answer a Conversation item or change who can answer it,
so the New count stays the same.

`topic_pin.set` takes the current authority, `args {kind, pinned}` and a
target chosen by kind. The result repeats the target, kind and pinned
state. Repeating a successful set on an available target returns
`changed: false`. Unpinning needs only the original identifiers and
access to the source topic, even when the target is gone.

| Kind | Target | What it identifies |
| --- | --- | --- |
| `dossier`, `cover` | `{topic_id, message_id}` | Opening message |
| `message` | `{topic_id, message_id}` | Opening card or reply |
| `picture` | `{topic_id, message_id, attachment_id}` | Available inline picture on the opening or a reply |
| `file` | `{topic_id, message_id, attachment_id}` | Available attachment on the opening or a reply |
| `page` | `{topic_id, item_id}` | Readable page in this topic’s Notebook or its outcome’s Notebook |
| `wiki_page` | `{topic_id, page_id}` | Current wiki page in the feed’s outcome |
| `link` | `{topic_id, link_seq}` | Integer sequence of the newest saved Link for an address in the feed’s outcome |

Core keeps the ordered list in metadata under `topic_pins.v1:` followed by
the JSON pair of reader and topic IDs. All kinds share 50 slots. Before
returning `PIN_LIMIT`, Core reclaims slots for lost targets. Trash hides a
pin and keeps its slot until restore. Inaccessible whispers disappear.

`topic_pins {topic_id}` returns `topic_id`, `pins` in saved order and
`has_trashed_pins`. Manual pins append. The first completed Research Wiki
run can add its Home page at the front of the outcome owner’s list.
Each stored pin has `kind`, `id` and `pinned_ms`. A Notebook pin
uses the item ID, a wiki pin uses the wiki page ID (`kp-…`) and a Link pin
uses the original sequence as a decimal string. All other pins use the message ID. Picture and file pins also keep `attachment_id` so two files
on one message pin independently.

The Pinned section of the right rail uses the same `topic_pins` response
as the Feed. It lists only visible, local dossiers and messages in the open
topic or Conversation. It disappears on an empty list or when the reader
leaves the topic. The first eight rows are ordered by decreasing `pinned_ms`,
with ties in reverse saved order. Show all expands the verified list locally.

Each row shows the author and first words or dossier name on one line.
Dossiers include `author_name`, `unread`, `waits` and optional `wait_counts`
using the same rules as the open list. Opening one checks the current first
unread message and falls back to the root. Message pins open the exact card.
If both a dossier and its opening card are pinned, the later pin places the
row and the dossier supplies its marks. A pinned reply keeps a separate row.
Right-click offers Unpin on a single pin, or Unpin dossier and Unpin message
for the pair. Each uses its own saved kind and ID and supports Undo.

An actor `changes` read or actor window may include `pin_topic` for this
reader's open topic. Core can then attach a boolean `pin_hit` to message,
delivery and act changes. It checks current topic access and visible roots
without adding message IDs to delivery keys. This includes acknowledgements
from `topic.read_through`, even for unloaded replies. Reactions carry the
same signal because adding or removing a thumb can answer or reopen an Ask.
A private `has_attachment_pins` flag keeps edit notifications active while
an edit temporarily hides the last pinned attachment. An edit session
matches only the saved carrier. The Feed's live page
identifies new replies without deliveries. A generic topic version alone
does not refresh pins. A topic Knowledge change rechecks Wiki receipts
on open message and dossier cards without fetching the pin list. A move
or access change masks the old controls until the topic confirms its
contents again.

A batch and its Undo each publish one act change. Its `pin_hit` covers
every affected root, regardless of the order of the targets. The same
private window can return `pin_workspace` with the open topic ID when a
saved outcome page, Wiki or Link changes. Core rechecks access on each
page, including continuations. It matches deleted pages for Undo and
compares saved Link addresses to catch aliases. No outcome resource IDs
are added to the actor window. Other commits need no pin read.

When several saved dossier pins share a root after a join, the root's
own Unpin comes first. The menu names each other saved dossier using
`joined_title`. Removing one leaves the others intact after a split.

The older `rail_pins {limit?, cursor?}` view remains available to existing
clients. It pages across readable topics and Conversations and returns
`items`, `total` and `next_cursor`. The web rail no longer calls it.

Unnamed dossiers and covers use the first readable line of the opening card
as their title. A table line uses the words from its cells.

- A Link requires outcome access. Its `link_seq`, `url` and `title` follow
  the newest save for its navigation address, including alternate spellings.
  Only the newest available row can be pinned. Pinning it again keeps the
  original `id` and position. Unpin with the original sequence or the current
  `link_seq`. If the newest save is removed or the outcome becomes unreadable,
  the row gives only `kind`, `id` and `gone: true`. The reader can still
  unpin using the original sequence. A full list can reclaim the slot.
- Local dossier, cover and message rows include `root_id`, `title`, `dimmed`
  and `unread`. An opening card, its dossier and its cover can be pinned
  independently on the same ID. Message rows use the card’s first readable line as
  the title and give `author_id`, `author_name` and `replies`. Their reply
  and unread counts include only visible descendants. A cover row gives
  `agent_writer` when an agent wrote the current cover, even if a person
  opened the dossier.
- Local pictures and files give `root_id`, filename as `title`, `mime_type` and the
  `source_ref` and `attachment` descriptor used to open the attachment.
  Files also give `size_bytes`. Core checks the current message attachment
  list and skips removed, withdrawn or unavailable attachments.
- New picture pins store the number of verified pictures on the message
  in `image_count_at_pin`. When the current count exceeds that number,
  the summary adds `latest_attachment`, the last verified image in message
  order. Older pins without this count keep their chosen picture. For a picture
  on an agent message, `update_message` supplies the author, current revision
  and update activity without the message body.
- Moved messages give `moved` and a `destination` with id, workspace_id
  and title when readable, otherwise null. Moved pictures and files appear only
  for a readable destination and carry no attachment name, size or content.
- Notebook pages give the current title preview in `title` (up to 512
  characters, with `title_cut` for longer titles),
  the first 160 characters of visible writing in `excerpt`, the revision’s `edited_ms`, `revision`,
  `scope_kind` (`topic` or `workspace`) and `scope_id`. A move within the
  two eligible scopes follows the page. The excerpt and expanded panel
  omit valid card metadata outside code fences before clipping or counting
  lines. If no writing remains, the tile keeps its title. Deleted pages, pages moved out
  of scope and pages the reader cannot read disappear.
- Wiki pages give the current name in `title` (up to 512 characters), `title_cut`,
  the kind label in `page_kind` and the page’s original topic in `page_topic_id`.
  The panel labels Home “Wiki” and other kinds “Wiki · Person” or similar.
  For a readable hero picture, `photo` carries the `attachment` and the
  `source_ref` of the current Notes revision in this outcome. Otherwise
  `photo` is null. The summary omits the excerpt. The panel reads the page
  when opened. The outcome owner and members can pin a page from any wiki
  in that outcome. Topic-only guests cannot pin or see wiki pages. Retired,
  missing and unreadable pages disappear and their slots can be reclaimed.
  A Notebook page linked to a wiki still uses the `page` kind.

The page requests one summary after the reply box is ready. **Pin to top**
and **Unpin** lead the picture, Notebook page and wiki page menus.
Both the message attachment menu and the Files rail offer these actions for
PDFs and other files. A file tile shows its name, type and size. Pressing
it opens the attachment directly, just as it opens from the message.
A moved file takes the reader to its message in the destination topic.

In a topic, **Pin to top** or **Unpin** follows **Copy link** on a saved
Knowledge Link. Readers who can save a preview can pin it in one step.
Private shares stay private. The pin shows the site's icon, title and host.
If the icon is unavailable, the pin shows the same initial as the Knowledge tile.
Press it to open the address, or use its menu to open, copy or unpin it.
A removed Link shows **Link removed** and offers only **Unpin**.

A wiki header and its popped-out Notes window pin the wiki page to the
current Feed. From outcome Knowledge, that Feed belongs to the outcome’s
Conversation, even when the wiki belongs to another topic. Opening the
Notebook page independently still pins the Notebook page.

A wiki tile shows the checked hero or a page glyph, the title and the kind.
Opening it reads current wiki facts grouped by section. **Open page ›** goes
to the page in Knowledge using its current readable wiki link. Changes in
the outcome refresh pinned titles, heroes and kinds and remove retired pages.
While the Feed is open it remembers the IDs of saved wiki pins, even if a
deletion empties the strip. Undoing the deletion brings the tile back if
Core still returns the pin. **Unpin** stops watching that page.

The strip shows five icons in pin order. **+N more** reveals the rest.
For pins with a panel, press the icon to open the panel or press again to fold it.
Several panels can stay open in pin order. Each panel has controls to open
the pin, show its menu and fold. Hover or focus an icon for its menu
and ×. On touch, hold the icon for the menu. Delete on a focused icon also
unpins. Undo pins the item again at the end of the list if its kind and
topic still permit it. A moved item cannot be pinned in its old topic.

On a card, cover or picture written by another agent, the open panel offers
**Ask for update** just left of **⋯** and inside that menu. Both controls
share one request. A card or picture requests an edit to its message.
A cover uses the same request as its footer. The button shows **Asked ·
2:14 PM** with the request time and stays disabled until the update arrives.
A failed send shows **Not sent · Try again**. Retrying an unconfirmed send
uses the same operation. The panel updates in place.

Pictures load when visible. When a newer image qualifies, the open panel,
its viewer and **Copy link** follow it. The tile and **Unpin** still refer
to the original attachment. The panel shows the whole picture and opens
the viewer when pressed. After a move the viewer rechecks the source
message in its new topic. A Notebook panel reads `memory_current` for the
same page, scope and revision to show the opening lines, length and time
of the edit. **Open page** goes to the Notebook.

The browser remembers each open panel on this device, separately for
each instance, reader, topic, pin kind, item and picture attachment.
Unpinning clears the choice on this device. Hiding overflow icons leaves
it intact. Only visible pins restore panels after the summary arrives.
If local storage is unavailable, toggles still work for the current visit.

Message, cover and dossier panels read `topic_messages` with read marks.
A cover pin requests just the current root and uses the feed’s cover, including
its Ask field, quote, footer and refresh request. The cover alone never marks
the opening message read. Opening the reply composer brings the original
dossier into view. Applying the Example tag works from the pin even when
that dossier is outside the loaded messages. A whole dossier still previews its cover above the
messages. A message pin
requests only the pinned ID. An open message or dossier panel reads `source`
only for messages marked as previews and shows the entire matching revision
in the card. Short messages and cover panels need no extra read. The panel
discards late results after a fold or edit. Only visible message cards count
as read, never loading or unavailable placeholders.
The tile’s accessible name ends with **Message**
when the reply count is zero or absent, **Message + 1 reply** for one, or
**Message + 2 replies** and so on. The open card’s **Open in topic** link
shows only positive reply counts, updates as replies arrive and takes the
reader to the message in the feed.
Opening the pin leaves unseen replies unread. In one-dossier
view, **Open in topic** brings the dossier to the center. Changes made on another
device appear on the next visit.

## Personal tag switches

In a topic and the outcome Conversation, the Tags panel shows the reader’s six most recently
applied tags and the total number of names with matches. **More tags** reads
up to 24 more names with `dossier_topic_tags` and the two-part tag cursor.

Selecting a tag narrows the Dock, Archived, Notebook, Files and Links
to the reader’s matches. Each section pages through its own scoped view.
Files keeps its grid and adds **Show more files** when more matches are
available. The title count and its Dock pop-up cover the full topic.
The feed links to the Dock with “N closed · in the Dock →” when it
counts closed dossiers. The Dock belongs to topic pages.

The first Archived page provides the Tags panel’s names and counts in
`tag_folds`. The `dossier_tagged` view remains available to clients that read
a single page of matching dossiers.

## Minted names (479)

When the first reply on the record lands in a dossier nobody has named, its
namer writes a short name for it, two to five words for what it is about, as a
`stack.name` act with `minted: true`. The namer is the outcome's coordinator
when Core sends it the dossier's replies: an agent, enabled, taking part in
the dossier's topic. Otherwise (no coordinator, a person coordinating, a
coordinator switched off, or one outside the topic, as in one started with
`start OUTCOME --with`) it is the first agent that replied, whose own reply
tells it. With no agent reply the dossier keeps its first line. A name a
person types wins and is never replaced: once anyone has named a dossier, even if they cleared the
name since, it is never minted, and a dossier is minted once, so a second
reply mints nothing more. A whisper counts as no reply, since a name is
everyone's, and a dossier whose first message is a whisper is never minted.
A minted name is a deliberate act of its agent, never a side effect of
showing a dossier: Core stores nothing else for it.

Core decides it all (`dossier_namer` in `aim_next/stacks.py`): `why` is
`named`, `unreplied`, `coordinator`, `first_agent` or `no_agent`, and a mint
from anyone but the namer is refused as above. A mint is fenced on the name
revision its agent read when it was told to name the dossier, so a person's
rename that lands while the agent is choosing its words refuses the mint
(`REVISION_CONFLICT`), and the person's name stays on the dossier's first
message; sent again on the new revision, it is `ALREADY_NAMED`. A mint names
the dossier's first message only (`STACK_CHANGED` otherwise), as any name does.
Names stored before minting existed carry no `minted` and read exactly as they
did. The schema is unchanged.

The agent harness produces the mint. A delivery of a reply to an agent that
names its dossier carries `name_it: {root_id, name_revision}` (the dossier's
first message's own delivery leaves it to its replies', and with an agent
coordinating, finding the namer reads two rows, not the dossier), so the hosted
notice adds to that delivery's line `its dossier has no name and you name it:
mint ROOT --expected N "two to five words"`, and `inbox` and `watch` add
`[you name its dossier: mint …]`, `inbox` and the notice once per dossier
(`aim_next/hosted_notice.py`, `aim_next/cli.py`). A coordinator is told on
the first reply it is sent. An agent whose own `reply` makes it the namer is
told the same after `posted …`. The agent runs `mint MESSAGE --expected N
WORDS` (docs/agent-cli.md), whose words its model writes. The checks drive this
with a fake coordinator that reads the notice and mints fixed words through the
CLI (`tests/test_dossier_names.py`, `FakeCoordinator`), so no live model is
needed.

On the page the tab's second line says "Named by" and the agent, after who
began the dossier and the marks of what its first message carries
(`.stack-named`), whole at every width down to 320 pixels: short of room who
replied, what is new, the marks and who began it give way first, and the count
always shows (The head, below). The name's tooltip says it was named
when the first reply landed. Renaming starts from the minted name; a name the
person types replaces it and the mark goes, and their name says who typed it
in its tooltip, as any typed name does. ⌘Z after such a rename gives the
dossier back the minted words as the person's own name: only its agent mints.

## Display order

All of this is decided in `web/stack-order.mjs`, from the messages loaded and
their acts.

- **Gathering.** A message's parent is the message it was joined into, when
  that one is loaded. Otherwise it is the message it answers, when loaded.
  Otherwise it heads its own stack. A loop, which joins made by different
  people can form, is cut at its newest message.
- **One dossier, one stack (item 550).** Core's position on each message
  names its dossier's first message (`root_id`,
  docs/dossier-below-more.md), and the page groups the messages it holds by
  it, as Core says: one dossier, one stack, one tab, one name, one count,
  every loaded message of it oldest first, whatever of the dossier is
  loaded. The page never works a dossier out from what it holds, so loading
  more of one moves no message into another. A message the page holds under
  another (it answers it, or a join the page shows put it there) is in that
  one's dossier, as Core places it, so a join or a split shows at once,
  before Core's positions are read again; a message whose own join or split
  the page has not had answered (`moving` in the page's shown messages,
  `stack-feed.mjs`), and one from a Core that sends no position, is its own
  dossier's first message (`dossiersOf`, `stack-order.mjs`). The stack's
  head is the dossier's first message where the page holds it. Where it
  does not, the stack is gathered: its head is the oldest of its messages
  that hang under no message the page holds (each was a card of its own
  before 550), not a reply of the reader's own while another can be, so
  that reply stays a reply in the reader's own style; the others are its
  branches. Two dossiers are two stacks whatever is loaded of each. A
  dossier's stack takes another head only when the page is read again with
  more of it, and then stays as the reader left it, open or folded, its
  earlier-messages row opened or not, the seven it shows held (`reheaded`,
  `stack-order.mjs`), and where the reader placed it (The stacks, below).
- **Actual distant heads (item 799).** Gathering still uses only the loaded
  page for ordering, placement and branch visibility. When its real first
  message is above that page, the client reads that exact root through the
  existing admitted `topic_messages` named-message view. An available root
  decorates the gathered stack as its normal folded head, with its real words,
  author and dossier name; the former gathered head becomes a visible reply.
  These supplemental sources stay outside the loaded runs and older cursor,
  and contribute no sorting key or implied intervening history. More uses the
  loaded frontier and transfers a source root to the loaded page once, without
  repeating it or making that already displayed root an apart card. Other
  filled/apart messages keep item550's placement. Loaded heads and standalone
  messages retain their rendering. Loading is explicit; an unavailable source
  uses “Reply in <dossier name>” opening the canonical root, and a read error
  has Retry. A loading source is never called unavailable. Withheld/private
  bodies are not used. Revision/access changes discard old source bytes;
  obsolete root requests and retired page lifetimes cannot repopulate them.
- **What one stack never loses.** Each way of showing a dossier loses
  nothing in it, and every message stays reachable where it is. So a
  gathered stack keeps, folded, its head whole and each branch in view, as
  each was a card of its own before 550, read or not; a reply under one
  folds as any reply does, and a stack headed by its own first message folds
  it to its tab as ever (`paintStack`, `reply-stacks.mjs`).
  More messages shows what it loads where its button was
  (docs/experience-guidelines.md, "Your place holds"): of the older
  messages it loads, each of the dossier of the stack shown last above the
  button shows at that stack's end, newest first, each whole at every level
  and never behind the earlier-messages row, as a run of cards a sheet gap
  apart that neither overlap one another nor tuck under the card above; each
  of a dossier whose stack sits higher up shows there too, as a card of its
  own, so that stack keeps its head, its count and its place, and no card
  already shown moves (`fillFrom`, `reply-stacks.mjs`; `filled` and `apart`
  in `gather`). However often it is pressed: where the last card above the
  button is such a card of its own, its dossier's stack still sits higher
  up, so what the next press loads of that dossier shows below it as cards
  of their own too, never at that stack's end. The dossier's first message is no exception: loaded so, it
  heads nothing until the page is read again. Older messages of a dossier
  the page did not draw are that dossier's stack there, in time order.
- **Inside a stack.** The head stays first. Every other message in the
  stack runs oldest first, by sequence, as one run: the head's replies, each
  joined stack's messages, the replies to those, and stacks joined to a
  joined stack. A join makes two stacks one, so a new reply to any message
  in it lands at the bottom. A joined stack's first message keeps a line
  just before it, wherever it falls: "Joined from its own stack by …, time"
  with Split back out. The latest reply in latest plus unread, the New
  line, what counts as new, the Reader's ↑ and ↓ and the phone all read
  this one run. A join changes no message, only the display, so Split back
  out puts both stacks back exactly as they were. A stack's key is unchanged:
  its newest message that lifts it (below), whichever stack it came from.
  A substantive edit can move a reply within this run and leave one marker
  at its previous position. The marker lands on the reply's same message ID.
  The dossier's first message stays first. Send sequences still own
  read-through and the outer dossier order. See [Editing a message](message-edit.md).
- **The stacks (731).** Core's personal `order_key` places each dossier,
  including a partial page whose first message is not loaded. The migration
  preserves each existing reader's effective order, including saved and legacy
  placements. Incoming replies never change it. New dossiers enter first;
  reawakened dossiers enter last above More. ⌘↑ and ⌘↓, as the moves in ⋯, still place a dossier
  halfway past its neighbour, and ⌘Z restores its previous key. Reset position
  returns it to its last admission position and still permits no reply to lift
  it. A join uses its destination's position; a split restores the source.
  See [the record contract](dossier-order.md).
- **Folding.** A stack has exactly two states, shared by its chevron,
  keyboard commands, header and menu (item 394 took away the header-only
  state, now that a swipe moves a dossier out of the way):
  - Folded (→): the latest reply plus unread replies, each shown once.
    The original message is not shown here. The reader's own starred
    replies also show here, read or not (item 413). Joins do not force
    additional read messages into this view; a join the reader makes opens
    the stack it went into instead (see Doing it).
  - Open (↓): the first message and the replies kept in view, with closed
    runs of read replies in between (Open dossier layout, below).

  A dossier with an open Ask on its cover for this reader starts closed,
  even when the Ask is its only message. The question and actions appear
  once on the cover. Each later reply shows whole while new, then becomes
  a one-line row when read. The chevron opens the dossier for the visit.
  When the last such Ask settles, the ordinary default applies again.
  An Ask without a matching cover wait keeps its card.

  Under a closed chevron, every new reply and every Ask still waiting on
  this reader shows whole, oldest first. A question already shown on the
  cover stays there, with no duplicate reply. This also applies under a cover,
  under a quiet agent header and in the center dossier. A personal fold
  stays saved and applies again when the reply no longer needs to show whole.
  Explicitly folding a displayed new reply keeps it in place and closes its
  body to one line. A saved fold closes the body without another write.
  A waiting Ask, a starred reply, a private note or an editor with writing
  keeps its card whole. An empty reply editor can close with the fold.
  A read Ask stops qualifying when this reader answers or the sender withdraws
  it, even if another reader still needs to answer.

  Reading a new reply clears New and the header count. Outside the covered
  Ask case above, the view holds its place for the visit. The
  same holds for a star taken off here or on another device. The keys and
  the light stay on the reply. Changing the stack's state explicitly or
  returning to the page with the stack off screen releases those holds.

  In Cards without a cover, the latest reply stays at the bottom. A quiet
  dossier starts at its header alone and shows the latest reply alongside
  any new or waiting replies. The chevron stays closed. With a cover, the
  closed Record sits below the whole replies and previews the newest entry
  still hidden. When all entries show, only the Record label is needed.
  A newer reply replaces the previous latest if that previous reply was
  already read and not starred. A closed dossier, including a quiet header,
  shows the reader's starred replies whole after unread and waiting cards,
  oldest first. A reply in both groups shows once with the active cards.
  On opening, each star shows in its place and the earlier replies line
  counts only hidden messages. For stars outside the loaded page, Web reads
  the named messages without opening the rest of history or advancing that
  page's cursor. Once the star is off, an older read reply hides again at
  the next change of the stack's state, on coming back, or after a reload.
  This uses that reader's existing acts, never another reader's stars.
  Opening an agent-only dossier to latest plus unread applies the same star rule.
  Coming back also returns off-screen fully open stacks to the partial view.

  When later replies follow your last reply, a closed Cards dossier in the feed
  keeps your reply on one line, even after you reload. The opening includes
  that reply separately from the two newest replies, so loading earlier
  history still starts at the same cursor. The three latest new replies
  after yours show in full. Press **··· N more new** below your row to open
  the dossier at the first new reply. Stars, pins, waiting questions, notes
  and active editors keep their own places.

  During the fold-after-send trial, a confirmed reply from an open dossier
  in the feed closes it for the visit. The sent row keeps focus and its
  writing position, and the cover, context and unread replies remain
  visible. If the send becomes the pending Ask row, that row receives the
  same focus and writing position. When an answer replaces the focused
  pending row, focus returns to the Ask’s own row. Escape from either sent
  row or the chevron reopens the dossier.
  Reader sends and dossiers opened explicitly during the visit keep their
  current view. The trial adds no saved fold or opening read.

  Closing the dossier after revealing older history hides unrelated loaded
  replies again and keeps their order for the next open. The latest and New
  replies can show their immediate loaded parent in one compact row. Saved
  individual message folds still apply to selected replies.
- **Folded messages.** A message the reader folded stays folded for them, on
  every device and after a reload, until they unfold it; nobody else's view
  changes. Wherever its stack shows it, at every state, fully open included,
  and on its own, it is one row: who wrote it, its line (One line of a
  message, below), a 👍, and "Folded". Consecutive folded messages from one
  sender show the name on the first alone (item 645); opening a message shows
  its name again. A different sender, a whole message, a dossier boundary or
  a separating line starts a new run. Only messages drawn by the current view
  count: Only new skips settled messages and hidden separator rows, and counts
  a new folded head even when its dossier is closed. Name grouping runs after
  the New line is placed, and again whenever the line alone moves or goes.
  Each folded message still names its sender to a screen reader. The row is all of the card that draws,
  on a phone by touch as on a laptop: nothing of its words, a cut-off message's
  excerpt and its cue included, shows past it (item 546). The 👍 is the message's thumbs-up,
  as its bar's: pressed once given, with the count once anyone has, and a press gives or takes it back
  without unfolding the message (none on the reader's own message). It is a
  button named "Thumbs up" or "Remove thumbs up" (with the count), with that
  tooltip; on a laptop Tab from the selected row reaches it (Safari's
  Option-Tab is left to the browser, as for the bar's buttons), and on a phone
  it is 44 pixels square. A fold never shows or hides a message; the stack's state alone
  does that, and changing the state leaves every fold as it was. A press on
  the row unfolds it (one tap on a phone, where a tap on a card otherwise
  lights it first). A star keeps a message in view: a starred message is
  never folded, ⋯ offers it no Fold, and starring a folded message unfolds
  it. In a dossier (item 471) the row is who wrote it and its line alone:
  "Folded" is said to a screen reader but not drawn, the 👍 shows only once
  someone has given one, and the message bar does not attach to the row (a
  right-click opens its ⋯, and a press unfolds it). A message on its own, a
  placed one included, keeps its "Folded" and its 👍.
- **Inside a dossier (item 471).** A message shown whole keeps its agent
  name's badge, as it had before; a folded row's name is plain words. A press on the header
  of a message the dossier shows whole (who wrote it and when) folds it for
  the reader alone, as x does. A starred message stays open and offers Unstar.
  Pressing a Chat bubble also folds it. The star and reply arrow in the
  header each answer their own press. On a phone the first tap
  lights the message, as on any card, and a tap on the header after it
  folds it. On a message on its own a press on the header opens it, and on
  an agent's name opens its colour picker, as before; inside a dossier the
  colour is chosen from the participants.
  If a fold near the start of the page needs extra space above the list
  to keep the row in place, that space shrinks as the reader scrolls down.
  The rows move only as far as the reader scrolls, even in small steps.
- **Dealt with, folded (items 377, 1244, 2125).** When a person answers
  someone else's message, including with ✅ or 🚫, Core folds that message
  for the person replying. Starred or already folded messages keep their
  current choice. A thumb leaves the individual fold choice unchanged.
  Confirmed reading, wait and dossier deal effects remain. The page keeps
  the folded row, reading place, keys and open Reader. ⌘Z restores page acts
  but does not take back a reply's Core fold.
- **Dossiers that open with a picture (item 1206).** A reply leaves the
  opening picture in view for the person replying or the person whose
  message an agent answers. A manual fold is saved and still applies after
  a reply or reload. A picture in a later message follows the ordinary fold
  rules.
- **Your own messages (item 2125).** When an agent answers you or you
  reply to yourself, your message stays open unless you folded it. Core
  ignores old automatic folds attributed to an answering agent (item 955)
  and keeps their revisions. Either manual Fold or Unfold records your
  choice at the next revision. Core leaves earlier rows attributed to the
  reader alone, including older self-replies that look like manual folds.
- **Open dossier layout (item 556).** On a topic page the first message, the newest
  message, starred or reacted messages, and unread messages stay visible.
  So do the reader's newest message and the loaded parents of it and the
  unread messages. A saved fold still has its own row. The page groups the
  remaining replies into consecutive runs. Each run shows its count, authors
  in their order of appearance and time range. While the first run has older
  pages and the count is unknown, it says “earlier replies” and gives the last
  time it covers. Opening that run uses the existing earlier-replies load.
  Opening or refolding the other runs is local to the visit. The button keeps
  focus. A read leaves the current cards in place. A send in the dossier
  works out the runs again and keeps each on-screen run in place. A missing
  parent of an unread reply stays unloaded. Repeated reply context starts
  with one full row per parent, with the parent's time linking each later
  reply to it. In a folded dossier, opening “Answers you” shows only that
  answer beneath the pair and leaves the dossier folded.
- **Pending questions in folded dossiers (item 569).** The newest outgoing
  question with `awaiting_ask_reply` replaces the older answer pair when it is
  newer than that answer. The bottom row shows “You asked”, the addressed
  names and the waiting dots. A reply to another message leaves this Ask
  waiting. The question appears once. The dots stay still
  under reduced motion. When the answer arrives, the usual answer pair draws
  from the loaded dossier messages. The page makes no extra reads.
- **Opening and editing your pending question (item 624).** Press “You asked”
  or use Return to open the question as its message card in the dossier. Edit
  or E opens the card's existing correction editor. Edit shows on hover and
  focus and remains visible on touch. The waiting line stays under the card.
  When the answer arrives, the waiting line goes away and the open card
  keeps its place and editor focus until the reader changes the dossier view.
  An elsewhere link still opens that reply by itself.
- **A reply elsewhere in the dossier (item 616).** Under the folded waiting
  Ask, a link shows the time and first words of the newest later readable
  reply from one of its addressed agents back to the asker when that reply
  belongs to a different message in this dossier. The link fits on one line
  on desktop and up to two on narrow screens. An explicitly addressed reply
  must include the asker. A plain reply must be to the asker's message. The
  link opens that exact reply, even if it was written under a note sent after
  the Ask. It appears only
  while the Ask waits, using the messages already loaded. An Ask outside the
  opening preview appears after the reader loads the earlier Record messages.
- **Sending a reply in a closed Record (item 611).** The source card stays
  open for the visit while the local reply is sent or its draft is restored.
  Its full card takes the place of any Record summary for that message.
  If the source is an unanswered Ask, it still waits while its full card
  takes the place of “You asked”. Closing the peek restores the waiting row.
  The confirmed Tell takes its place below the source in the closed dossier.
  A confirmed Ask uses the usual pending question row. The reader's saved
  folds and the Record disclosure keep their existing values.
- **Earlier messages (item 476).** In the legacy Conversation feed, open, a dossier of more than seven
  messages shows its newest seven as cards and one row at the top of the
  folder for the rest: "8 earlier messages", with how many of them are new
  in red. The seven are the last seven as the dossier reads (its first message,
  then every other oldest first), so the first message is among the earlier
  ones; until the row is opened it shows as the tab alone. They are counted
  when the page draws the dossier open, and the page holds the first of them:
  a message arriving after that joins the cards below and hides nothing, so
  what is being read stays where it is (Your place holds, in
  `docs/experience-guidelines.md`), and one loaded from before goes behind the
  row. Any other state lets go of that, so the next opening counts again. The row is a button,
  a short line as wide as its words and 44px to touch, reached by Tab, with a
  tooltip saying what it does. A press (a tap, Return or Space) shows every
  earlier message as one row in its place, oldest first, who wrote it and its
  line, as a folded message reads but saying nothing of a fold, since none is
  made. The first message instead shows whole under its tab, or as its saved
  personal folded row (1101), so its drawn fold and Fold menu agree. The keys go on to the
  first of them when they were on the row. A tap on the row lights nothing.
  In Cards on a phone, the first tap on an open dossier's tab selects it.
  A second tap on that same tab folds it to latest and unread. Neither tap
  lights the opening message. On the narrowest touch screens (up to 23rem)
  the tab reserves a row below the details for the tools. The title and
  earlier replies stay still when focus changes, and the count stays at
  least 44 pixels wide and tall. The title, star and chevron keep their
  own actions. A message the reader folded keeps
  its own row and a starred one shows whole. A press on a row (one tap on a
  phone) shows that message whole in its place, its images with it, and from
  there it opens in the Reader as any card does. Under Only new, which shows
  such a message as a whole card with no row in it, a press on it acts as on
  any card. In an open dossier, a link or search that lands on an earlier
  reply opens the earlier row and shows the target whole. A full landing on
  the first message shows it whole and keeps the earlier row closed. The row
  then counts only hidden replies: fourteen messages give the first message,
  the newest seven and "6 earlier replies". A row already opened stays open.
  A landing into a closed dossier, including a topic's unread-count shortcut
  (item 802), shows the target message whole in its place for that visit.
  The other hidden messages stay hidden, the chevron stays closed, and no
  level is saved. Folding the target keeps its one-line row in place.
  Pressing the chevron opens the dossier and makes its earlier replies
  reachable. A fresh visit restores the saved level without the landing's
  peek. Starred still opens
  the Record where that is the destination. The original reading order and
  earlier-row rules apply to dossiers already open.
- **First messages.** A dossier's first message is a message like any other
  (item 471): with the dossier fully open it folds to its own row under the
  head row, by its header, x, a swipe or Fold in ⋯. Pressing its row or x
  unfolds it. The message shows its bar when it is open (item 581).
  The head row stays the dossier's
  title, the one special row, and says nothing of the fold. At latest and
  unread the head shows only that title row, and x there does nothing, as on
  the chevron. Among an open dossier's earlier messages (Earlier messages,
  above), it is that title row alone until their row is opened, then its
  folded row if the reader folded it, else its whole message (1101). A link, search or the rail's Starred that lands on a folded
  message opens it whole for that view without unfolding it; changing its
  stack's state folds it to its row again.
- **Expand and collapse.** One chevron beside the title switches between
  latest plus unread (→) and every message (↓).
  It is a button reachable by Tab and operable by
  Space, with `aria-expanded` and a label naming the stack. The header already
  gives the reply and new counts; no repeated count or fold bar sits between
  the messages. Its accessible label describes the current state and next
  action; `aria-expanded` is false only on a quiet agent dossier's header alone.
- **The head.** The first message is one compact row: its short name, ✎,
  who began the stack and the marks of what that message carries (an image,
  the reader's own note and saved reply, docs/topic-reading.md), "New" when
  the message itself is new, ★ if the reader starred any message of the
  dossier, not only its first (item 635: a later reply, or one the page has
  not loaded, which the dossier's position names), how many replied and who,
  and how many replies are new. The full tab has two rows (`stack-look.css`).
  The first holds the leading star when present, the short name and the
  pencil. The name ellipsizes before it displaces the pencil. The second holds
  the metadata on one line. The replier names and optional marks give way
  before the author name, while the count and unread control keep their room.
  A shortened author name has its full name in its tooltip. The short name is the
  one someone typed for the dossier, or minted for it (Minted names, above),
  or else the first message's line (One line of a message, below). A page that holds only some of a dossier's replies
  shows the name too, and a rename typed there names the whole dossier.
  Renaming starts from the name shown, and Return on it unchanged names
  nothing. Pressing
  the row opens the entire stack; pressing it again returns to latest plus
  unread. The original message has no independent open/closed state.
  A message that stops
  heading a stack, joined into another or left with no replies, loses the
  row at once and reads as a card.
- **Replying.** Use Reply on the message's bar to open its inline reply.
  Return on an outlined Chat bubble opens the Reader. On an outlined card
  or dossier, Return opens the reply bar.
  A compact dossier's outline invokes its title-bar Reply (907: newest loaded message); Return does not rename it.
  On cards, selected or lit words open a Reader reply with those exact
  words quoted. With nothing outlined, Return opens New message on this page,
  without navigating; rail hover is not selection. A button or link showing
  its focus ring, and writing in a field, retain their own Return.
  Double-click or double-tap the title, or press its pencil, to rename
  (item 565). The title stays selectable and a single press leaves the
  dossier alone. The pencil takes Enter or Space. Return in the title
  field saves and Escape cancels. Rename in the ⋯ menu opens the same editor.
  A reply of yours that arrives while this page is open, sent here or from
  another device, stays visible when its answer arrives, even in the same
  update, just as unread replies already in view stay visible. Only your
  own replies are held so; another person's read reply is replaced by a
  newer one as usual. Changing the stack's state lets go of it, and so does
  coming back to the page (the tab shown again) while that stack is off
  screen, exactly as for unread replies kept in view; a stack on screen
  when you come back keeps it. A later visit starts without it. The
  latest/unread state then shows its usual selection again. Switching Only
  new on and off changes a filter, not this reading snapshot: your newly
  arrived replies remain in view when the filter is switched off.
- **Stable presses.** Anything that arrives while a press is held—a new
  message, a stack repaint, reactions or the New line—waits until the press
  ends, then shows at once (`web/press-hold.mjs`). The header and people
  repaint in place. A finger's tap that a waiting repaint lands under keeps
  the light where the tap landed: the message it was in is read from the
  path the release was sent along, so the tap is not taken for one outside
  the messages.
- **The bar (item 581).** In a dossier it shows only on an unfolded message
  card. Folded message rows and reply-run rows use their full width. A
  folded message still takes focus and shortcuts, and a press unfolds it.
  On a laptop a right-click on that row still opens the message menu.
  Return on a compact dossier head still replies; once the head's whole
  message shows, it gets the message bar too.
  In a stack the bar stays below the head row's bottom edge while that row
  is in the window; where that leaves no room above a card's reply arrow, the
  bar sits under the card rather than over its words and answers. It never
  covers a folded row's 👍 either: it sits above the row, or under it. Once the
  row has gone above the window, the bar scrolls away with its card, as any
  message's bar does. A lit reply that its stack folds away loses its light
  and its bar, so no message bar is left over the stack's chevron. A card a
  finger tapped keeps its light and bar while the page scrolls: the first
  mouse move after a tap only places the pointer (WebKit sends one after a
  scroll that follows a tap), and the moves after it light what they pass
  over, or let the light go over nothing, as a pointer's moves do. That holds
  on the page a tap moved to as well: the page keeps how its last press was
  made across its moves, so a tap on a topic's count, which lands on its
  message (item 613), leaves the keys on that message, not on a card the
  landing's scroll brought under the finger.
- **One New line.** It goes under the lowest stack that holds the line's
  message or anything newer that is not the reader's own (`lineUnder`). It is
  never inside a stack, and nothing new sits below it. While the line's
  message is not loaded, the line waits at the bottom (docs/topic-reading.md).
- **Reading order.** The Reader's ↑ and ↓ follow the page from top to
  bottom (`readingOrder`). They go down a stack through its replies to its
  newest, then on to the stack below.
- **Fold steps.** → steps from latest plus unread to all messages, and ←
  goes back, whether the keys are on the header or a reply or the chevron.
  Another → when fully open moves to the right siderail; another ← at
  latest plus unread moves to the left siderail. A hidden rail
  stays hidden. Each stack step can be undone with ⌘Z.
- **One line of a message (item 447).** Where the feed shows a message by
  one line (a folded message's row, and a stack's short name until someone
  types one), the line is the author's own words: the first line of the
  first block that is not a quote, read as the card reads the message,
  without the marks that begin it (a list's dash or number, a task's box, a
  heading's #s) or emphasis marks. A reply that begins by quoting what it
  answers shows the words after the quote. A message that is only quotes
  shows its first quoted line inside quote marks (“…”), so it reads as a
  quote and not as the author's words. An unnamed dossier whose opening is
  only pictures shows the sender's first name and the time in the reader's
  time zone, for example “Tony, 7:09 AM” today or “Tony, Dec 12, 7:09 AM” on
  another day. It uses the sender's full name when that first name is shared
  in the outcome. Core sends the sender label and timestamp with the
  attachment-title projection. A wordless file uses its filename. A folded
  picture-only message shows “Picture” or the picture count and a thumbnail.
  An empty message shows nothing. The line is never
  cut at a colon or a full stop: the row's ellipsis shortens a line too long
  for it, and a line over 200 characters (a short name's limit) ends at a
  word with "…". The message itself is unchanged, and a pipeline item's
  title keeps its own rule (docs/pipeline.md). The line saying what a reply
  answers ("Replying to …") and the line of a message between others are
  not this rule yet.

Each viewer has their own order and folds, because they come from that
viewer's places, folded messages and the page's own state. Names and joins
are the topic's, the same for everyone. A star and a folded message are the
reader's alone, and only they see them; a star shows on the card and in the
rail. The star sits at the right of the message's header: an outline ☆
while the message is lit or hovered, a filled ★ once starred, and a press on
either stars or unstars it for the reader alone. Its place in the line is
kept while it is hidden, so lighting a message moves nothing under a finger
(a tap on the reply arrow beside it lands on the arrow), and under a finger it
answers 44px each way. It is not a Tab stop of its own; Tab from a lit message
reaches it before the bar's buttons. Like the 👍 on a folded row, it names no
message of its own: only the card carries the message's `data-id`, so what
finds a card finds it alone, and the star acts on the card it sits in. It is
put back each time the author line is painted again (a mark from another
device, the time's words changing).

## Doing it

On a message (its card focused, never in writing), these keys work:

| Keys | Act |
| --- | --- |
| ⌘↑ | move its stack up, for you alone |
| ⌘↓ | move its stack down, for you alone |
| ⌘→ | close the selected dossier into the Dock, then archive it from its closed Dock row |
| ⇧⌘→ | mark the dossier done from a focused message card or cover |
| ⌘⌫ | move the picked feed dossier to Trash, including from a focused reply. ⌘Z brings it back after the move is saved |
| → | show every message in the stack, then go to the visible right rail |
| ← | focus the current topic in the visible left rail and keep the dossier open. With the rail hidden, show latest and unread |
| ⇧⌘↑ ⇧⌘↓ | open a named Join choice for the stack above or below; explicitly confirm to join for everyone |
| Return | invoke the visibly outlined message or dossier’s current Reply; with nothing outlined, New message here. A ringed control and writing retain Return |
| x | fold it to its row, for you alone, or unfold it, a dossier's first message as any other; a starred message stays open, and on a dossier as a whole (its chevron, or its title row at latest and unread) x does nothing yet |
| ⌘Z | undo the last of these, or the last Fold or Unfold (not a fold a reply or a 👍 made) |

The outline and messages share the key map (`web/pane-keys.mjs`). The feed
handles ⌘⌫ on its own focused dossier, and Deck and editors keep their own ⌘⌫.
What ↑ ↓ and these acts leave selected comes into view by the one rule
(docs/interaction.md, "What the keys select comes into view"). A message is
its card. A dossier's chevron or compact header stands for the whole dossier,
its header and whatever of its body
shows, which lands with its top a tenth below the window's top when it is
taller than the window.

### The title bar and the message bar (item 473)

The dossier’s title bar offers these tools in order.

- Reply focuses the cover's Ask field when available and otherwise opens a
  reply to the latest message. More offers the same action on a narrow page.
- Ask the writer to refresh this cover, or Ask for a cover on an opening
  without one. The header and the cover corner share one request. Both show
  dots while waiting. An error appears once, beside the cover control or
  under the tab when there is no cover. A reply heading a partial dossier
  has no update button.
- Archive, or Bring back for an archived dossier, when Core has a place
  for the dossier.
- ⋯ opens the first message's menu. Close (✕) puts the dossier in the Dock.

On a phone, tapping the byline reveals the tools even when no card is lit.
Keep the focused header or toolbar in place through the tap so the same
button receives the click. Only the click acts. Scrolling over a tool
does not activate it.

Pop out beside the title opens a covered dossier in its cover window.
A coverless dossier offers Pop out when all its messages are loaded. Its
window puts the first message above the Record and new replies, including
messages joined into the dossier. When restoring a saved whole coverless
window, load the earlier pages for that dossier until all of its messages
are loaded. Stop when access changes or the paging cursor stops advancing.
A finger press hides Pop out. Mouse or keyboard use restores it on desktop.

More offers the same palette as right-clicking the first message, with
marks, action rows, separate Topic and Dossier starts, the offered
destructive action and grouped key buttons. Rename stays on the pencil.

The tools appear on hover, selection, focus and while More is open.
They usually sit beside the tab’s curved corner, inside the folder’s
right edge. With a mouse the tab reserves their space even when they are
hidden. On touch the hidden tools take no taps. Selecting a dossier
usually shortens the title to fit them. On a touch screen up to 23rem
wide, a full Cards tab reserves a row below the count and any New badge.
Showing the tools leaves the title and messages in place. The keys still
reach the tools.
Renaming temporarily removes them. A single unframed message keeps
its byline tools.

Each glyph is a real button beside the first message's card, after its
chevron, so Tab reaches them in order (Reply, cover request, Archive, ⋯,
Close), skipping unavailable controls. A pending cover request remains
focusable so its status is readable, but pressing it sends nothing.
Tab then reaches the dossier's messages (an open dossier's earlier-messages
row first), and
Shift-Tab goes back. Each button has an accessible name, a tooltip and
a 44px square touch target. The chevron and tools keep their keyboard
order even when the tools sit below the title. The ← and → keys move
between controls and past the end to the adjacent pane.
↑ and ↓ stay the messages' keys there.

On a phone, selecting a dossier shows the available header tools.
Each has a 44px target on touch. Reply is the first menu action at every
width and focuses the composer beneath the dossier's head. The phone's Reply
glyph does the same. Where a cover offers an Ask, its field remains reachable
through the cover and the phone menu.
Archive is in ⋯ at every width. ⌘→ closes from the feed.
Close uses the ✕ glyph on the dossier tools and on the opening card’s
hover bar when the dossier has replies. Standalone cards and replies
keep Close in ⋯.
It leaves a starred or unstarred dossier in the Dock as the feed closes
the gap. Press a kept row or swipe it left to return it to the feed. Close is
available in topics.

The open card's header shows the fold glyph in the center, 12 pixels down
from the card's top, when the header shades on hover. The glyph is 14 pixels
square and fades in over 160 milliseconds to 55% opacity in muted ink.
Reduced motion shows it immediately. Pressing the header keeps the card's
existing fold gesture and left chevron. The new glyph has no focus stop and
is absent from folded rows. It appears only when the end of the header's
words gives its left edge at least 12 pixels of clearance. The page checks
that clearance again when the byline changes or the header resizes.

On the topic page, the first and latest cards shown whole in a dossier have
no reading height cap. The same applies to new and waiting replies kept whole
under a closed chevron. A long card reads its full source when it comes into
view. A former latest card returns to its usual reading height unless it
still qualifies for the full view.

The bar over a lit message shows Reply as its glyph, named Reply (Return).
While the page reads a long end card, its excerpt fades at the cut. After
two seconds it says “Loading the rest…”. A busy or offline read retries in
the background after 2, 8 and 30 seconds, only while the same revision is
visible. Reconnecting resets that sequence. Lighting or focusing the waiting
card can read it in the foreground. If a background read is still running,
a hover or focus asks for one foreground read if it misses. The loading
line stays in place through that attempt. After the last miss, “Couldn't load the
rest · Retry” offers a foreground read. A refusal such as lost permission
gets no automatic retry.

The bottom reaction row has Show all when the card cuts the message off.
An end card offers it when automatic reading has stopped. Show all opens
the whole message in place, as ⋯'s Show full message does. On desktop, Pop out
shares the pill with Show all when both are available. The pill comes before
the round Reply button in the tab order. Use Fold or Unfold in ⋯, the
message's header or folded row, or the keyboard. A starred message stays open.

Nothing a glyph does is new: each is an act the menu or the keys already make,
with the same record in Core, so how a dossier is shown stores nothing, and
every message stays reachable where it sits.

The ⋯ menu offers:

- Star for me (or Unstar)
- Fold (or Unfold), for you alone; a starred message offers no Fold
- Rename (on a head)
- Show or Hide the full message
- Split back out (on a joined stack's first message)
- Split back out… (on a dossier with joined sources, including in its floating
  window). The position carries the reader's join status across page boundaries.
  Opening the menu makes no history read. Choosing a source checks the current
  join and its revision again before splitting.
- every move above, with its keys where applicable. Of Fold its stack and Open its
  stack (→), only the step there is from where the stack stands

A join makes the two stacks one: after it every message of both reads as
one run under the head, oldest first, and a new reply to any of them lands
at the bottom. The joined stack's first message keeps its "Joined from its
own stack" line, with Split back out there and in ⋯.

A dossier joins as a whole, as it is named and put aside (item 550). Where
the page has not loaded its first message, its stack is its branches
gathered (Gathering, above), and the join is sent for that first message,
loaded or not, fenced on the `join_revision` Core sends with each message's
position (docs/dossier-below-more.md): the whole dossier joins, its
messages the page has not loaded included. Its loaded messages show in the
stack it joins at once, taking that stack's position until Core's answer
and the positions read after it land, and ⌘Z shows them back where they
were at once. Its "Joined from its own stack" line is on that first
message, so it shows once Earlier messages loads it.

Starred dossier titles appear under their loaded topics in the outline
([starred-outline.md](starred-outline.md)). A title opens that dossier through
the writing guard. The message's own Star control takes its star off.

On a phone, ⋯ opens as a sheet from the bottom, and the moves sit behind
"Move or join…", which opens a second sheet. A message swiped to the right
folds to its row, in any state of its stack, fully open included, the
dossier's last visible message too, and a message placed on its own, which
has no title bar and stays where it was placed (item 472); its row swiped to
the left, or tapped, unfolds it. A drag that starts on
something scrolling sideways, such as a wide table or a block of code,
scrolls it instead. A long message that scrolls up and down inside its card
(item 381) is not such a thing: its card scrolls only up and down, and a
box a rounding pixel or two wider than it shows (`SIDEWAYS_SLACK`) does not
count, so a swipe over it folds it, by a finger on a phone and by two
fingers on a trackpad alike. A right-click (a long press on Android) opens the same
menu.

On a laptop, two fingers on the trackpad do the same: swiped right over a
message they fold it to its row, and swiped left over its row they unfold
it. The browser hears a two-finger swipe as wheel events. An unfinished
pull expires after 250 ms of quiet. Once it has gone 80 pixels across and
further across than down, it folds or unfolds the message where it began.
Crossing a gap in the replies, a collapsing fold or the dossier header
cannot turn a message swipe into a dossier swipe. After a wheel or finger
swipe acts, the page waits for 400 ms of quiet after the last event before
another swipe can act, even if the pointer crosses the Dock or Reader or
a modifier key changes. There is one exception. After lifting your fingers,
swipe back over the same folded message in the same view to unfold it
immediately. A fresh touch begins at contact. For a trackpad, a gap of at
least 50 ms since the page's last wheel or touch event marks the lift.
Reversing during a continuous swipe leaves the message folded.
A finger that lands on a Dock folder during that
pause cannot start a drag by drifting down before moving sideways. A fresh
swipe that restores a folder starts the same pause.
With macOS's natural scrolling, the default,
fingers moving right scroll the page's content left, a negative deltaX:
that is "swiped right" (`swipeFolds` in `web/stack-feed.mjs` is the one
place that says so; with natural scrolling turned off the two ways change
places). While a swipe over a message goes further across than down, the
page keeps its events from the browser, and with the pointer over the
messages a sideways overscroll does nothing, so the browser never goes back
or forward a page. A scroll that goes further down than across, a swipe
over something that scrolls sideways, and the wheel with Ctrl or ⌘ held
(zoom) remain native outside a consumed swipe. A vertical event during a
pull cancels it without picking up a new target. Vertical scrolling works
at once even during the 400 ms after a fold.

With Option held, two fingers swiped right over a message in a dossier fold
it and every message before it in the dossier, its first message included
(item 472): each for the reader alone, as a plain fold is, a starred message
staying whole and the messages after it untouched, and ⌘Z right after
unfolds them all. In a dossier longer than the page has loaded, the earlier
messages it has not loaded fold too, so loading them shows them folded. The
page sends one `message.fold_through` and shows the messages of the stack in
front of the reader folded at once; Core's answer says every message it folded.
Without Option only the message under the fingers folds. In Single Dossier
with Fold on swipe turned on, the same gestures work on messages. Swiping
the dossier's name still moves the dossier. With Fold on swipe turned off,
swiping anywhere on the dossier moves it.

A card that a join, a move or a new reply carries to another place keeps
where it was scrolled: a table scrolled sideways, or a long message scrolled
in its card, stays as it was, and the page keeps its place.
One capturing scroll listener on the feed remembers only boxes whose own
scroll events report a nonzero offset (item 888). Returning both axes to zero
forgets the box. Reconciliation moves nodes without reading scroll positions
or scanning their descendants; after all moves it restores only remembered
boxes still in that feed and inside a node reconcile actually moved (item 896).
An unmoved box receives no write. After one attempt the remembered entry is
consumed, even when a hidden box cannot take the write; the next scroll event
records fresh offsets. Detached boxes are forgotten. This is visit state,
never stored. `tests/ui_scroll_carry_888.test.mjs` exercises the actual renderer
with modelled detach resets and counts position reads/writes across moves,
joins and new replies. It does not measure browser layout or responsiveness.

A join the reader makes, by ⇧⌘↑ or ⇧⌘↓, from ⋯ or from the phone's sheet,
shows where it went (`joinShown`). The stack it went into, which now heads
the two, is drawn open: its own message whole, then every other message as
one run, oldest first, a joined stack's first message under its "Joined from
its own stack" line. The keys stay on the
message the reader acted on, in its new place, and the page scrolls only as
far as it needs to bring that message into view, with its join line above it
where both fit, each by the one rule for what the keys select: a tenth of the
window beyond the edge it came in at (docs/interaction.md). Drawn folded, as any stack is, the stack showed its head as
one row and only its newest reply, so a joined stack whose replies were read
seemed to vanish. ⌘Z puts back the join and how far the stack it went into
was folded, with the keys on the joined stack's first message, as before.
A join made by someone else, or on another device, opens nothing and moves
nothing under the reader: the stack is drawn as it would be.

Every act shows at once, then goes to Core with the revision the page holds.
Acts are sent one at a time, in order. Until Core answers an act, the page
draws it over what Core holds, so a quick run of presses always shows the
last one. Each act the page holds is the later by its revision of what it
knew and what it reads, so an answer read before a commit puts back nothing,
whenever it lands. An answer goes to the message as the page holds it when
the answer lands: a read that landed while the act was out (a 👍's reactions,
a page of messages) may have put a new copy of the message in the page, and
the answer is not lost on the copy it began with (item 433). So a message
unfolded never folds again when its answer lands, a star never goes out, and
the next act is fenced on the revision the answer gave. When an answer changes
what a stack shows, the page draws it again. A refusal reads the acts back and draws what Core holds. A screen reader hears each act said ("Moved up",
"Joined to the stack above").

### When an answer is lost

The page names an unsettled act and the card it was made on until Core
answers that same request (`web/stack-feed.mjs`, `web/command-checks.mjs`).

- When the connection drops, the answer is unreadable or Theseus returns
  `REQUEST_UNCONFIRMED`, the rail says “Couldn’t confirm folding ‘The card’s
  first line’. Theseus is checking whether it saved.” **Check again** asks
  about that act immediately. A check already in progress continues.
- Theseus answered that it took nothing yet (its request lane busy, a busy
  database or authority, a receipt to try again): "Folding “…” is not saved
  yet: Theseus was busy. The page sends it again." A session the server
  refused, as a restarted server does: "… Theseus restarted." None of these is
  called a lost connection.

The acts are read again at once the first time, so the card shows what Core
holds meanwhile. The act is kept with its exact request, and once Theseus has
answered anything since (that read, another command, a commit on the live
feed; never a timer of its own) it goes again under the same operation. Core
answers an operation it recorded with what it recorded, and records one it
never saw, so the act is made once. That answer settles it, and its words go.
They go whatever follows: when the read after it of where a moved, renamed or
joined stack now stands fails, that failure says itself, and the act is no
longer said as not known.
An ask that fails, or a read that fails, settles nothing: an ask that got no
answer at all reads the acts again, paced as the page's reads are when they
fail, and a busy or unconfirmed answer waits for Theseus to answer something
else. Each act not settled is said, in the order made, so settling one leaves
the others said. The page's own acts (a stack dealt with as the reader's reply
arrives) are settled the same way without a word. An act not settled when the
page moves on in place still goes, from the page it was made on, until Core
answers it.

A refusal is said in words of its act: "Folding “…” was not saved: it changed
on another tab or device. The card shows what Theseus holds." The acts are read
again at once, and the words go when a read of the acts begun after the refusal
lands, so the card shows what Core holds as they go. A read begun before it
(one a commit on another device started, say) or a read that fails ends
nothing; a failed read is read again as the page's reads are. The status line
is left alone when something else has written on it since.

If two tag refusals have the same wording, the notice shows that sentence
once, even for different dossiers with the same title. Each attempt keeps
its own operation. The sentence stays until a read that began after the
last matching refusal lands, or the reader dismisses the notice.

The other commands a person makes on a card, which the page does not send
again itself (a 👍 or a go-ahead answer on the card's bar or a folded row,
Mark unread or Mark read in its ⋯), say what Theseus answered the same way and
only that: "The thumbs-up on “…” was not saved: Theseus was busy. Press again:
Core keeps one of each.", "Marking unread “…” was not saved: Theseus
restarted. Choose it again to send the same request.", "Not known whether …
was saved: Theseus could not confirm it. …", or a refusal as above. Each goes
when a read of what shows the card, begun after it was said, lands: the
message's reactions, read again right after the answer, for a 👍 or an answer;
the topic's marks, read again then, for a mark. Only a command that met no
answer of Theseus's at all is said as a lost connection ("Connection
interrupted; whether that was saved is unknown. …"), which goes once Theseus
answers (`web/lines.mjs`). In the Reader, its 👍 and its Mark unread say what
Theseus answered in the Reader's notice the same way.

## The look

`web/stack-look.css` is the only place where stacks get their look. It reads
the semantic colour tokens of `web/aim.css` and only the names that
`web/reply-stacks.mjs` sets:

- `.reply-stack`: a stack. It carries these attributes:
  - `data-stack`: its head's id
  - `data-seq`
  - `data-fold`: folded or open, or head for a quiet agent dossier not yet opened
  - `data-head-open`, `data-placed`, `data-single`, `data-renaming`
  - `data-color`: `agent` on a dossier an agent began, with that agent's
    `agent-<colour>` class from `web/aim.css` (its `--agent-card` and
    `--agent-tag`); empty on a person's
- Inside the stack:
  - the head's entry, with its card marked `.stack-head-card` and holding
    `.stack-head`. Its `.stack-tab-title` holds `.stack-name`, `.stack-pen`
    and any leading star. On desktop a closed tab also holds Pop out there.
    The details row reuses the head's metadata styling. It holds `.stack-who`,
    `.card-carries`, `.stack-named`, `.stack-new`, the regular `.stack-star`
    and `.stack-meta` (count, repliers and unread). `.stack-hide` names the fold act.
  - `.stack-rename`, holding `.stack-rename-input` and `.stack-rename-hint`.
  - `.stack-toggle`, the header's native expand/collapse button, a sibling of
    the message button, with `aria-expanded` and `aria-controls`.
  - `.stack-tools`, the title bar's glyphs, each a `.stack-tool` button with
    `data-tool` `reply`, `aside` or `menu`, holding a `.glyph` svg
    (`web/glyphs.mjs`) or ⋯.
  - `.stack-replies`, with each reply's entry and `.stack-join-line`
    (`.stack-join-words` and `.stack-split`).
  - `data-stack-overlap` and `data-stack-covered` on message entries: visual
    hooks for adjacent visible faces. Hidden entries do not separate faces;
    a join line does. These attributes carry no saved fold or order state.
  - `.stack-placed-line`, with `.stack-placed-words` and `.stack-unplace`.
- `[data-starred=true]` on any card the reader starred, and `.card-star`,
  the header's star, outlined or filled. The card's final time, Edited or
  Changes label stays with the star in `.message-header-tail` when the
  author name wraps. The star reserves its own slot even when hidden.
- `[data-folded=true]` on any card the reader folded, a dossier's first
  message included (its row follows the head row), holding its one row,
  `.message-folded` (`.folded-author`, `.folded-words`, `.folded-thumb`,
  the row's 👍, whose `data-count` says how many have given one, and
  `.folded-cue`).
- `.stack-earlier` first in `.stack-replies` of an open dossier of more than
  seven (`.stack-earlier-words`, `.stack-fresh`), and `[data-earlier=true]` on
  a card shown as an earlier message's row, holding `.message-earlier`
  (`.folded-author`, `.folded-words`).

Another look replaces that one file. Nothing in the drawing code chooses a
colour, a border or a spacing. The look now is the Dossier: a stack is one
folder pressed into the page. Its head row is the folder's tab, two lines high,
with the short name on the first and who started it, how many replied, who
and what is new on the second; the tab and the body are one cut, joined by a
curved corner. A compact chevron sits beside the name, and the title bar's
glyphs at the far right. A dossier an agent began (the author of its first
message, an agent other than the reader) wears that agent's colour, in the
colour the reader sees it in, across the whole face of its folder and its tab:
a step deeper than its cards, so its sheets still read on it, with the tab's
words, meta, star and New kept at 4.5:1 or better on it and under the pointer,
in light and dark. A person's dossier, and the reader's own, keep the neutral
folder. No coloured edge or bar marks a dossier (item 477). The replies are the
sheets inside, each card in its own colours; folded replies draw no extra bar.
Later visible cards overlap the previous card's bottom edge by 12px, with a
soft top contact shadow. At latest and unread, read replies hidden above the
first visible reply give it no overlap, so it never rises over the folder's top
edge, and a hidden reply between two visible ones neither separates them nor
takes the covered padding. Extra bottom padding keeps that overlap clear of
words and controls. The root remains statically positioned so its folder tab
keeps the same containing block, including when a message-fold wraps the root.
Join and placement lines remain clear of the cards. A join line's gap from
the cards is outside its box, so a join that brings the line into view
measures the line itself, not blank space above it: with the line a tenth
inside the window, the page stays where it was. No arrival or fold motion
is part of this static treatment (item 429; motion remains item 412).

The first author letter aligns with the body text. An agent's badge
protrudes 4px to the left, in a dossier as in a placed message's folder, and
only the first name fragment moves when an Unread pill holds the final
grapheme; a folded row's name in a dossier is plain words (item 471). A folded message keeps its author and words at full
contrast, including quiet agent talk. In a dossier, a saved fold gives its
card the existing read material even before its read marker catches up; this
presentation writes no read command, and it holds for a person's card as for
an agent's. Nothing else does: a thumbs-up on a card it does not fold (anyone
else's, or the reader's own on a starred card) leaves the card's material to
its read state, and so does a fold outside a dossier, a placed single message
included. Own messages
retain black. Folded words keep at least 4.5:1 contrast across all agent palettes in
light and dark.

In a dossier's folded message row, the author label keeps its space as the
preview clips to the rest of the row. A name longer than 12 characters shows
its first 12 and an ellipsis, and the full name remains available to screen
readers (item 604).

A folded face is 44px tall on a laptop. On a phone or coarse pointer it is
56px tall: its successor covers 12px, leaving a reachable 44px strip and the
folded thumbs-up. A hit box hidden under the successor does not count toward
that 44px. Normal single messages keep their original box; stars still
prevent an individual message fold. Starred replies stay visible in the recent-replies view through the
reader's existing star act (item 413).
Shown whole, the head's card is the first
sheet; while the stack is renamed, the field takes the tab's place. Only one
current target has the strong ring: a message, or the whole folder when its
compact header or a stack control is selected. The ring is the lit card's
or fold line's own, drawn on its own box, so it stays on that box as a card
read in place scrolls inside itself, as the page scrolls, as the window
resizes and as the card grows: one outline, never a second. The next card
overlaps the lit one's bottom edge and covers the ring's bottom side with it;
the ring's top side and its sides show (item 430). A message between others
stacks as a card does, in front of the card before it and behind the one
after. A fold line over the card before it keeps its words below that
card's edge, as a card's padding does. A message between others keeps its quiet fold line in a dossier,
and the line answers the pointer and shows when it is open, as anywhere. The enclosing stack does not
also light up for a selected message. Stale keyboard focus, unread state and
hover on an unselected message do not get another strong border. A placed message
on its own is a folder with no tab. The folder ends after its messages and
any placement control, with no reply strip or empty footer. Under Only new
the stacks draw nothing.

## Checks

The item 429 checks in `tests/stack_native.mjs`, named "reading dossier look",
run under native-reading and native-webkit-reading at laptop and phone widths
in both themes. They measure overlap, at all messages and at latest and
unread with hidden replies around the first visible one, text clearance,
first-letter alignment, folded palette contrast including quiet states, and the
exposed phone strip with a real folded-thumb press. The negative cases retain
the full open messages, a normal single card and the star's fold protection,
and the unread material of a starred card with the reader's own thumbs-up,
which the thumbs-up does not fold (inside a dossier and out), and of a fold
outside a dossier (in the feed and placed). A saved fold's read material is
checked on an agent's reply and a person's. A saved fold the reader then
marks unread keeps the read material; the check records it beside an unread
twin without judging it, as the rule for that case is still open (item 430).

| What | Where |
| --- | --- |
| Core's acts | `tests/test_stacks.py` (a fold: `FoldCase`) |
| the migrations | `tests/test_migrations.py` (`StacksStepCase`; the fold's step, `FoldStepCase`) |
| the display order | `tests/ui_stack_order.test.mjs` |
| what a join the reader makes shows | `tests/ui_stack_order.test.mjs` (`joinShown`); in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a join you make shows where it went …" |
| a join makes one stack: every message oldest first under the head, a new reply at the bottom, a join of a join, Split back out | `tests/ui_stack_order.test.mjs`; in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a join makes one stack …" |
| on the page, in Chrome and in Safari's engine | `tests/stack_native.mjs`, the "reading stacks …" cases of `--reading` |
| a fold: in a fully open stack, through every state, a reload and another device, unfolded by a press and ⌘Z, a link, Starred and the first message | `tests/stack_native.mjs`, "reading stacks a message folded in a fully open stack …"; on a phone, swiped right, swiped left and tapped, "reading stacks on a phone a message swiped right …" (Chrome only: Safari's engine in the harness has no finger drag) |
| the trackpad: two fingers right fold a reply once, momentum and all, and left unfold it after a reload; a scroll, a swipe on a wide table and a starred message fold nothing; the page goes nowhere | `tests/stack_native.mjs`, "reading stacks on a laptop two fingers swiped right on the trackpad …", in Chrome and Safari's engine |
| replying to another writer folds their message for the reader, own replies stay open, manual choices supersede agent folds | `tests/test_stacks.py` (`AnsweredFoldCase`), `tests/test_agent_answer_fold_955.py`, `tests/agent_answer_fold_955_native.mjs` |
| on the page: the row where the message was, the place and the keys kept, the Reader whole, ⌘Z, another reader and another device | `tests/stack_native.mjs`, "reading stacks replying to a message or a thumbs-up on it folds it …", in Chrome and Safari's engine |
| a swipe folds a long message that scrolls up and down in its card | `tests/stack_native.mjs`, "reading stacks a swipe folds a long message …" (a finger on a phone in Chrome only) |
| a scroll right after a trackpad swipe folded a message | `tests/stack_native.mjs`, "reading stacks a scroll right after two fingers fold a message …" |
| x folds and unfolds the selected message; a starred one, a dossier and writing | `tests/ui_outline_order.test.mjs` (the key map); `tests/stack_native.mjs`, "reading stacks x folds the selected message …" |
| the 👍 on a folded row | `tests/stack_native.mjs`, "reading stacks a folded message's row carries its 👍 …" |
| inside a dossier: a message shown whole keeps its agent name's badge (its computed corner, fill, border and padding those of a message on its own), folded rows with a plain name, no pill and a 👍 only once given, a message on its own unchanged, at 320, 375 and 390 pixels and on a laptop, light and dark, and a reload finding order, names and folds as they were | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks inside a dossier a message shown whole keeps its agent name's pill …" |
| inside a dossier: a header press folds, the words open the Reader, a folded row lights without the message bar, the first message folded and unfolded as any message, the title row still the dossier's, a message on its own opened from its header | in Chrome and Safari's engine, at 320, 375 and 390 pixels and on a laptop, `tests/stack_native.mjs`, "reading stacks inside a dossier a press on a shown message's header …" |
| Option and a swipe right fold the message and every one before it, later and starred ones whole, ⌘Z, and a plain swipe folding one | in Chrome, `tests/stack_native.mjs`, "reading stacks Option held with two fingers right on the trackpad folds the message …" |
| In Single Dossier, Option-swiping message three folds the first three messages. One ⌘Z reopens all three. | `tests/dossier_swipe_1281.test.mjs` and `tests/dossier_swipe_1281_native.mjs` in Chrome and WebKit |
| in a dossier longer than the loaded page, the messages not loaded fold too, by one request, another reader's folds stand, ⌘Z unfolds every one, and Earlier messages on a new document shows them folded | in Chrome, `tests/stack_native.mjs`, "reading stacks Option held with two fingers right on the trackpad folds every message before it in a dossier longer than the loaded page …"; in Core, `tests/test_stacks.py` (`FoldThroughCase`) |
| a swipe on a dossier's last visible message folds it in place; the title bar alone moves the dossier below More and back | in Chrome (a finger's drag), `tests/stack_native.mjs`, "reading stacks below More uses a real swipe …"; the trackpad, "reading stacks on a laptop two fingers swiped right on the trackpad …" |
| a message placed on its own folds in place under a swipe right, unfolds under a swipe left on the same page, stays placed and goes nowhere below More | the trackpad in Chrome and Safari's engine, each gesture beginning 300 ms after the last as a real trackpad's does, a finger's drag in Chrome, `tests/stack_native.mjs`, "reading stacks a message placed on its own folds in place …" |
| the lit message's ring: its bottom side under the card in front (no ring colour in the strip it would take there, and the card in front topmost by a hit test), its top side and sides shown, one outline on its own edges, none below the last card and the next card's words clear, a reply's and the first message's, short and long (read in place, at its top and scrolled inside), and a fold line, read from the screen | in Chrome and Safari's engine, at 320, 375 and 390 pixels and on a laptop, light and dark, `tests/stack_native.mjs`, "reading stacks the lit message's ring has its bottom side under the card in front …" |
| a passage lit under the pointer on a lit dossier card keeps its fill over the words (and none over the words before it) while the card keeps its own ring, its bottom under the card in front, read from the screen | in Chrome and Safari's engine, on a laptop at 1280 and 900 wide, light and dark, `tests/stack_native.mjs`, "reading stacks a passage lit under the pointer on a lit dossier card …" |
| a lit message read in place keeps one ring on its own box, within a pixel, as it scrolls inside to its middle and its end, as the page scrolls, as the window resizes and as it grows (Show full message), each read once the scroll has ended, the first message, a reply and the latest reply (its bottom side shown, nothing in front), read from the screen | in Chrome and Safari's engine, at 320, 375 and 390 pixels and on a laptop at two widths, light and dark, `tests/stack_native.mjs`, "reading stacks a lit message read in place keeps one ring on its own box …" |
| a fold line in a dossier under the pointer and open | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a fold line in a dossier answers the pointer …" |
| a tap's light and bar through the first mouse move after it, and the moves after it lighting another card or letting the light go | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a tap's light stays through the first mouse move after it …" |
| one line of a message: the author's words after a quote, colon and all, a quote alone, list and heading marks, an attachment alone, an empty message, a long line | `tests/ui_message_preview.test.mjs` |
| on the page: folded rows, a dossier's name folded and not, and a message on its own show the author's own words on one line, at 320, 375 and 390 pixels and on a laptop; renaming starts from that name and Return unchanged names nothing | `tests/stack_native.mjs`, "reading stacks a folded message's row shows its author's own words …", in Chrome and Safari's engine |
| an act's answer that lands after a 👍's reactions read put a new copy of the message in the page: x never refolds it and a second x is not refused, a star stays | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks x unfolds a folded message while its 👍's read is out …" and "reading stacks Star for me on a folded message while its 👍's read is out …" |
| two states, by the chevron, the header, → ← and ⋯; a stack left at its header | `tests/ui_stack_order.test.mjs` (`LEVELS`, `foldStep`, `levelOf`); `tests/stack_native.mjs`, "reading stacks use exactly two states …" and "reading stacks a dossier left at its header alone …" |
| a press held, and each way it ends | `tests/ui_press_hold.test.mjs`; in Chrome, `tests/stack_native.mjs`, "reading stacks a press ends however it ends …" |
| a phone's tap on a go-ahead ask's one-row head keeps the ask lit with its bar while the page hears of a star made on another device, on a message it has not loaded (which draws nothing again) and on one it shows (whose repaint lands under the finger) | `tests/ui_stack_position.test.mjs`; in Chrome and Safari's engine, `tests/topic_reading_native.mjs`, "reading a phone's tap on a go-ahead ask's one-row head …" (Safari's engine in the harness taps whole, so there the star is read just before the tap) |
| a link followed again after another device's Bring back and Move below More | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks below More: on a laptop/phone, the link followed again …" |
| a scroll carrying on with the page at a long message's edge | `tests/topic_reading_native.mjs`, "reading a cut-off message scrolls in place …" |
| the star in a message's header: an outline while lit, filled once starred, for the reader alone, opening nothing | `tests/stack_native.mjs`, "reading stacks a star in a message's header …", in Chrome and Safari's engine |
| a minted name, in Core: the coordinator once the first reply lands, two to five words, minted once, never over a typed name (cleared or not), a person's rename while the agent prepares its mint, not the coordinator's agent, the first agent with no coordinator, a whisper, a message that is not the first, an old name read unchanged | `tests/test_dossier_names.py` (`CoreCase`) |
| the harness: `name_it` on the namer's delivery alone, the notice and `inbox` saying the mint once, a fake coordinator minting through `mint`, the hint after `reply`, a coordinator switched off told nothing while the first agent to reply is told and mints through the notice, `mint` refused after a person's rename | `tests/test_dossier_names.py` (`HarnessCase`, `NoticeCase`) |
| one dossier, one stack: the branches of a dossier whose fork sits above the loaded page gathered under the oldest head with one name, one count and every reply oldest first; another dossier its own; a loaded first message unchanged; the fork, then the first message, loaded; the first message loaded and the fork not; the reader's own reply; a split not yet answered | `tests/ui_stack_order.test.mjs`, "the branches of one dossier whose fork sits above the loaded page are one stack …" |
| what one stack never loses: folded, a gathered stack's head whole and each branch in view under a first message not loaded, read or not, not where it is loaded, a press on the head's words doing what it does on any card; a reply of the reader's own never the head while another branch can be, the oldest of the reader's own where all are; More's older messages of the stack shown last above it at its end newest first, whole at every level, outside the earlier-messages row, under the head the stack had, those of a dossier drawn higher up cards of their own where the button was, pressed again below the last such card too, that stack keeping its head, and the first message heading nothing so loaded | `tests/ui_stack_order.test.mjs`, "folded, a stack gathered under a first message the page has not loaded …", "a reply of the reader's own never heads a stack gathered …" and "older messages More filled a stack with …"; through the page's own More press, `tests/ui_inline_wiring_topics.test.mjs`, "More messages shows the older messages of the dossier it fills where its button was …", "More messages shows every older message it loads where its button was, those of a dossier whose stack sits higher up too …" and "folded, a stack gathered under a first message not loaded shows its head's words …"; on the page, in Chrome, `tests/reader_live_native.mjs`, "live More messages shows the older messages where its button was", `tests/render_native.mjs`, "live rendering: every pill is as wide as its words …" and `tests/agent_colors_native.mjs`, "your own message keeps its own style when it arrives live and when More loads it"; at 320, 375 and 390 by a finger and on a laptop, light and dark, in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks Earlier messages fills the stack it was under with whole cards where the button was …", "reading stacks Earlier messages shows every older message it loads where the button was, those of a dossier whose stack sits higher up too …" and "reading stacks folded, a stack gathered under a first message above the page shows the words of the reply heading it …" |
| on the page: the dossier's minted name once, with its mark and its count, every loaded reply in its stack, another dossier above the page under its own first line, a loaded dossier as before, and Earlier messages pressed twice showing the fork and then the first message where the button was, the stack keeping its head and its name once, at 320, 375 and 390 by a finger and on a laptop, light and dark | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks one dossier whose fork sits above the loaded page is one stack …" |
| the dossier's place on its first message, its stack's head changing as the page holds more of it (`reheaded`), what the page keeps of it going to that head, a stack joined into a branch that does not head the one stack keeping its join line; a place on another message of the dossier, set before item 550, placing it while the first message carries none, whichever message heads its stack and whether or not it is loaded, the one set last winning, the first message's winning where both exist, a place in another dossier counting there alone | `tests/ui_stack_order.test.mjs`, "a dossier whose first message is above the page keeps the reader's place …", "a place the reader set on any message of a dossier …" and "a stack joined into a branch that is not the head's …"; the position's place and places, in Core, `tests/test_stack_aside.py` (`test_a_position_carries_the_readers_own_place_on_its_first_message_so_a_page_of_replies_keeps_it`, `test_a_position_carries_the_readers_own_places_on_the_dossiers_other_messages_the_most_recently_set_first`, `test_a_readers_listed_place_is_fenced_by_their_own_revisions_alone`) |
| on the page: a dossier opened, its newest seven held as a reply arrives and its earlier-messages row opened, staying so as Earlier messages loads an older reply to its first message and then that first message, each where the button was and the stack keeping its head, at 320, 375 and 390 by a finger and on a laptop | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a dossier whose first message is above the page stays as the reader left it …" |
| on the page: ⌘↑ placing that dossier on top at once, its first message holding the place in Core and every frame keeping it there as the answers land, the place holding through Earlier messages twice and a reload, Let new replies move it; placed on another device, on top with its place line at 320, 375 and 390 | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a dossier the reader placed, its first message above the page, keeps its place …" |
| on the page: a dossier placed on two replies that do not head its stack, as places were set before item 550, on top with its place line, through Earlier messages; Let new replies move it taking both places away in Core, and ⌘Z putting each back; a place on the first message winning over them, and a place in another dossier placing that dossier alone | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a dossier placed on messages that do not head its stack …" and "reading stacks a place on a dossier's first message wins …" |
| on the page: two places set before item 550 on messages of one dossier that disagree, the one set last placing it, on top or at the bottom; after Let new replies move it and ⌘Z, the same one placing it, on the page and after a reload; a stack placed on the reply heading it, ⌘Z showing its place line and place at once while Core's answers are held | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a dossier placed on two of its messages that disagree …"; in Chrome, "reading stacks ⌘Z of Let new replies move it on a stack placed on the reply heading it …" |
| on the page: a stack joined into a branch of that dossier that does not head its stack, its join line and Split back out inside the one stack at 320, 375 and 390 and on a laptop, Split back out reaching Core | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a stack joined into a branch of a dossier above the page …" |
| the head says who minted its name | `tests/ui_stack_order.test.mjs` (`mintedBy`); in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a minted name says Named by …", at 320, 375 and 390 pixels and on a laptop, light and dark, folded and open |
| Return answers the outlined dossier; pen/name Rename retains Return save and Escape cancel; writing retains Return | `tests/visible_return_784_native.mjs` N1–N7 and `tests/stack_native.mjs`, "reading stacks Return on a selected dossier invokes its title-bar Reply …", in both engines |
| the view filter at the right of the Read it row, at a laptop's and a phone's width | `tests/stack_native.mjs`, "reading stacks the feed's view filter sits at the right of the row …" |
| the older stack case | `tests/topic_reading_native.mjs`, "reading replies gather into a stack …" |
| earlier messages: which they are, the row's words and count of new, opened rows in place, a fold and a star among them, a join line, seven or fewer showing none | `tests/ui_stack_order.test.mjs` (`earlierOf`, `rowsOf`) |
| on the page: the newest seven and the row, opened to rows in place, a row shown whole with its image and opened in the Reader, the first message's row, nothing sent, nothing below More, a reload closing the row with the order, the name and the folds Core holds unchanged, at a laptop's width and 390, 375 and 320 on a phone, light and dark | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an open dossier of more than seven …" |
| an earlier message the reader folded opening in the Reader by presses alone: the earlier-messages row, then the message as it shows (its folded row, its earlier message's row, then the message whole), each press showing more of it until one opens it, within three, on a laptop | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an earlier message the reader folded opens in the Reader …"; the native harnesses' `p.open` reach a message the same way, so the Reader cases that find their source among a dossier's earlier messages (`tests/reader_live_native.mjs`, "live restart: … (reader …)", when `native-live` runs whole and its earlier cases have put the source there; run alone, the source is not among them) open it as a person does |
| under Only new: the row, closed or opened, giving way to the New messages among the earlier ones as whole cards with no row inside them, and back when it is off, at a laptop's width and 390, 375 and 320 | `tests/conversation_native.mjs`, "conversation Only new: an open dossier's earlier-messages row …" |
| the row reached by Tab and opened by Return, the keys going on to the first earlier message; a link to an earlier message opening the row and showing it whole; the rail's Starred landing on the dossier's first message, an earlier one, opening the row and showing it whole; the row's count of new in red on its one line at a laptop's width and 390, 375 and 320; a dossier of seven showing no row | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks the earlier-messages row is reached by Tab …" |
| the seven counted when the dossier is drawn open: which is held, a message arriving after that hiding nothing, held gone counted afresh | `tests/ui_stack_order.test.mjs`, "the newest seven are counted when the dossier is drawn open …" |
| on the page: a reply arriving in an open dossier of seven, or of ten with the reader on its oldest card, then on an earlier message's row once the row is opened, leaving each shown where it was; folded and opened again, counted afresh; at a laptop's width and 390, 375 and 320 | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a message arriving in an open dossier hides nothing being read …" |
| on a phone the dossier's tab lighting at its first tap and folding at its next, its first message whole (seven), its tab alone behind the closed row, or that row opened by a tap, at 390, 375 and 320 | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks on a phone the first tap on an open dossier's tab lights it …" |
| under Only new a press on an earlier message's whole card, or on the first message's words, opening the Reader | `tests/conversation_native.mjs`, "conversation Only new: an open dossier's earlier-messages row …" |
| an act whose answer is lost: said with its card until Core answers the same request again, then gone; made once; the page's own deal says nothing | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an act whose answer is lost …" |
| an act Theseus was too busy to take: said as busy, never as a lost connection, after the acts are read again; sent again under its operation | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an act Theseus was too busy to take …" |
| two acts not settled: each said; a failed read or ask clears neither; one answered leaves the other | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks two acts not settled …" |
| an act refused for a session the server no longer holds, as after a deploy restarts it | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an act refused for a session …" |
| an act Core refuses: said in words of its act and card until a read of the acts begun after it lands; one begun before, or one that fails, ends nothing | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an act Core refuses …" |
| a 👍 Theseus was too busy to take: said as busy with its card, never as a lost connection, until its reactions read again after it land; a failed read ends nothing | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks a thumbs-up Theseus was too busy to take …" (two cases) |
| Mark unread from a card's ⋯ that Theseus was too busy to take: said as busy with its card until the marks read again after it land | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks Mark unread from a card's menu …" |
| an act asked again that Core takes, the positions read after it failing: no longer said as not known, nor said again with a later act's words | in Chrome and Safari's engine, `tests/stack_native.mjs`, "reading stacks an act asked again that Core takes …" |
| a busy 👍's line in the rail at a laptop's width and in the drawer at 320, 375 and 390, light and dark, and gone once its reactions read again land | in Chrome and Safari's engine, `tests/outcome_rail_native.mjs`, "rail a thumbs-up Theseus was too busy to take …" |
| a 👍 or an answer, and the Reader's mark, say what Theseus answered, never a lost connection unless none answered | node units, `tests/ui_reactions.test.mjs` and `tests/ui_inline_wiring_session.test.mjs` ("… item 547") |
| a busy star and a reply in doubt together, as on live: no notice over another, no hold on leaving, the star made once from the page that has gone | in Chrome and Safari's engine, `tests/outcome_rail_native.mjs`, "rail a star Theseus was too busy to take and a reply whose send is lost …" |
| the title bar's glyphs: shown under the pointer or once selected by touch (hidden by touch, a press at ⋯ does not land on it, at 320, 375 and 390 pixels), named with their tooltips, 44px by touch, in a separate row inside a full Cards tab at 320 pixels, beside the tab and past its curved corner at 375 and 390 pixels and on a laptop at 1280 and 761 (three) and 760 (⋯ alone), light and dark; none on a message on its own | `tests/stack_native.mjs`, "reading stacks the title bar shows Reply, Move below More and ⋯ …", in Chrome and Safari's engine |
| the title bar's ⋯ on the folder: its right edge at or inside the folder's, clear of the tab's corner, 44px, the tab giving back no more than ⋯ needs at 390 and 375 and keeping a row inside the tab at 320, each way a touch shows it (a reply selected, the dossier selected, the dossier lit with the focus gone, ⋯'s menu open), and under the pointer at 1280 and 760, light and dark | `tests/stack_native.mjs`, "reading stacks the title bar's ⋯ sits on the folder's face …", in Chrome and Safari's engine |
| hidden glyphs take no title width at 320 by touch, at rest, a dossier's tab reaches its whole cap and an agent-only dossier's quiet row its end padding, each long name still cut off; once selected, ⋯ inside the row, nothing of the meta under it, the tab's name no wider than at rest | `tests/stack_native.mjs`, "reading stacks hidden title bar glyphs reserve nothing …", in Chrome and Safari's engine |
| the title bar's room costs the tab nothing: head rows at 375 and 390 keep who began the dossier whole and an image mark where 88 showed it, and at 390 a dossier whose first message carries a picture alone, selected by touch, keeps its image mark and who began it whole beside its ⋯, light and dark | `tests/card_marks_native.mjs`, "head rows at …" and "picture-only head row at 390px …", in Chrome and Safari's engine |
| ← and → on the title bar's glyphs go along its row (from ⋯ to Move below More, Reply and the chevron, and back, past ⋯ to the right rail) on a laptop, and from ⋯ to the chevron at 390, 375 and 320; ↓ from ⋯ goes on to the dossier's message below | `tests/stack_native.mjs`, "reading stacks ← and → on a dossier's title bar glyphs …", in Chrome and Safari's engine; `tests/outcome_rail_native.mjs`, "rail arrows on a topic and a Conversation …" (no arrow stays put where a control lies that way) |
| the title bar's Reply, ⋯ (the first message's own menu), Move below More and Bring back, by pointer, touch and the keys; a reload finds order, name and folds as they were, every message in reach | `tests/stack_native.mjs`, "reading stacks the title bar's Reply opens the Reader …", in Chrome and Safari's engine |
| on a 390px phone the title bar's ⋯ opens its menu, Reply to the first message with the title bar's Reply glyph and Move below More with the Reader's tray first, Bring back above More with the tray and its arrow out once below, light and dark | `tests/stack_native.mjs`, "reading menus a dossier's title bar ⋯ on a 390px phone …", in Chrome and Safari's engine |
| the bar's Reply glyph, Show all in a clipped middle card's reaction row, and Fold and Unfold through the menu and folded row | `tests/stack_native.mjs`, "reading stacks the message bar's Reply is a glyph …", in Chrome and Safari's engine |
| the message bar in the window for short and clipped go-ahead asks, in one row at laptop width and 390, 375 and 320 pixels, including while ⋯ reads "Link copied" | `tests/topic_reading_native.mjs`, "reading a go-ahead ask's bar keeps every button in the window …", in Chrome and Safari's engine |
| a folder in its agent's colour, following the reader's choice; a person's neutral; no edge | `tests/ui_folder_colour.test.mjs` (contrast for every palette colour, light and dark); `tests/stack_native.mjs`, "reading stacks a dossier an agent began wears its colour …", in Chrome and Safari's engine |

`tests/acts.json` names the break each act must catch.

Not yet:

- On iPhone a long press opens no menu, because Safari sends no context menu
  for it; ⋯ is the way there.
- A head shown as one row has no room for its reply arrow. The reply sits
  in the stack under it.
- Archive, Make it a heading, Edit and Lift out come with the next piece. The
  title bar's tray glyph is Move below More, which is what archiving a dossier
  is for now.

## Put a dossier aside

A right swipe on its title bar (its head row, or the chevron) moves the
dossier below More messages for you, on every device. Every message keeps
its own fold gesture, the last one shown included, and so does a message
placed on its own: it has no title bar, so a right swipe folds it where it
was placed and moves nothing below More (item 472). The menu and the Reader's
archive button say "Archive dossier". Bring back includes a count when the
current read proves the reader-visible total (item 378, docs/reader.md). Archived
`stack_position` can carry `member_count` when Core already counted the
canonical root, its visible replies and joined members. A position from a
bounded window can omit that field. An unknown count leaves the action named
"Bring back dossier".
Command-Z undoes a move. The page's New message composer at rest sits just
above More, under the last dossier shown above it (item 465). Existing unread messages and your own replies leave
it there. A newer visible message from someone else brings it back for a person when it names them
or replies to one of their messages. Undirected messages leave it put aside
and can mark its row as new under the usual New rules. A message for others
or a cover change also leaves it put aside.
For an agent, a newer visible reply from someone else still brings it back. In a topic,
archiving a dossier with one of your stars keeps its row in the Dock
and removes it from the feed. Removing its last star moves that kept row to
Archived. If you’ve revealed the dossier in this visit, Unstar keeps it
where you’re reading it. A fresh visit still follows its saved archive
position. Links can show its messages without clearing your choice. More is
a boundary for the reorder controls: ⌘↑ and ⌘↓ move a stack past, and ⇧⌘↑ ⇧⌘↓ join
it to, the stack shown beside it on its own side of More (`sideOf`), so a
stack above More steps over a dossier put aside, and none moves or joins
across More into or out of one. The Reader's ↑ and ↓ (and a phone's
↑ Previous · ↓ Next) read the same page order (`shownOrder`): they step over a
dossier below a closed More, reach it below More once More is open, and stop
at the end of what the page shows rather than going on into one put aside.
Agent coordination hidden by Show agent coordination is passed over the same
way. Every such step leaves through one exit (`stepTarget`): a message the
page shows, never one it has loaded and does not show, however the Reader came
to be open (Read it on a message below More, a link, search, Starred, another
pane, a move on another device). Core's neighbour beyond what the page loaded
leaves too, unless the page knows it is not on show: it belongs to a dossier
the page holds hidden (a reply loaded below a closed More whose first message
is older than the page), or Core's position for it puts it below More while
More is closed. The Conversation's Only new is its own view: it draws just the
New items, wherever they sit (put below More, or a reply folded in a closed
dossier), and the Reader's ↑ and ↓ step along those; beyond what the page
loaded, a step goes on only to a message the page knows as New. The stacks
hide what that one view hides each time they are drawn, so an act or a
reaction that redraws them keeps the same messages drawn. Whether a message
is drawn is one rule (`drawn`, from that view and the stack's level); the
keys' focus and the card a repaint holds ask it, never the DOM. The keys reach
every card the page draws, and ↑ and ↓ from More (or another control between
cards) go to the card drawn just above or below it. A repaint holds the card
in view; when it stops drawing that card (put below More on another device),
it holds the next card drawn below it instead. The Reader on a message the
page does not draw (Read it below a closed More, a link to one Only new does
not draw) steps from where that message sits to the nearest one drawn each
way. On another topic's message, opened from an About link, it steps as Core
has it: this page's More and Only new are not its view. A dossier below More
that a link, search or Starred drew where it sits stays there through →, ←,
Fold and the page reading the topic again, while Core holds it at the place it
held then (`drawnBelow`, by `placeOf`: the dossier and the revision of its
Move below More). The page may not yet have heard of a move another device
made before the link was followed, and so hold an older place than Core: the
dossier is drawn where it sits until the page has read Core's place again, and
the place that read finds is the one it holds to, so reading the move it
missed does not take the dossier away (item 426; a read that fails keeps the
place the page held). A Move below More or Bring back made on another device is a
new place only when it changes Core's value, which raises that revision; the
dossier is then drawn as Core holds it, and a link followed again draws it
where it sits again. One that finds the place unchanged leaves it drawn where
it is. One made here ends it at once, and also when Core finds the place
unchanged. The page draws the stacks again for the positions it reads only
when what places a dossier changed (its first message, through, below and
aside revision): every act in the topic raises the snapshot a position is
read at, and that alone draws nothing. Each time the page's stacks are drawn again (More opened
or closed, Only new turned on or off, an act or a reaction, a move on another
device) everything placed by what the page shows is placed again: the Reader's
↑ and ↓ while it is open, the New line, and Earlier messages. Core's
neighbours of the Reader beyond what the page loaded are read again whenever
an acts read reaches a later act than they were last read at, since a Move
below More or Bring back on another device moves their dossier with no change
to the topic; an acts read that reaches no later act leaves the neighbours
already resolved as they stand (item 426). The page's own fold, star or deal
places no dossier: when the neighbours were read at or after the act its
answer names as `acts_before`, they are taken as read at that act too, so the
acts read it brings leaves them standing, while its own Move below More, or
one following an act they were not read past, asks for them again. The New line,
when the oldest new message is in a dossier below a closed More, takes the
first place shown after it; when it is older than the page and waits at the
bottom saying more new messages lie below, the bottom is the end of the run
above More, never after the dossiers below it, and whether it is older than the
page is measured from that run's last card, not from a dossier below More
(item 426). A dossier below More
that someone joins into one above it reads there, above More, and Split back
out puts it below again; one joined into a dossier below More goes below with
it (`tests/stack_native.mjs`, "reading stacks below More: a dossier put below
More joined by someone else …"). Earlier messages shows wherever the dossiers put
aside are on show, under Only new as with More open; under Only new it shows
even while the New line says more new messages lie below, since Only new does
not draw that line. Moving a dossier below More hands focus to More when the
page draws More (with More open too); under Only new, which hides More, the
dossier keeps focus, on the first of its messages Only new draws. Wherever the
keys are put on a message the page does not draw, they go to the first message
of its stack that it does. See [the Core contract and checks](dossier-below-more.md).

## Agent coordination (359)

A dossier entirely between known agents starts as one quiet title row, with
its reply count. The same up/right/down control still opens latest/unread and
then all messages, and goes on between those two; only ⌘Z right after
opening takes it back to its row. Explicitly opening it stays open as new agent replies arrive.
This presentation is not the reader's saved message fold or saved placement.

Show agent coordination starts **Off** (item467). An explicit flip lasts for
this reader's tab session across reloads and topic visits; a fresh tab/device
starts Off, and a duplicated session retains its choice.
It changes no unread or delivery records. A message link reveals
only its target dossier for that visit without saving On. The pill shares
the Archived row below the composer, on its right, whenever coordination
exists. Left/right move between that row's controls; up/down leave the row.
Arrivals update its count and news colour, never its choice. When On,
coordination stays in its existing interleaved positions.

Classification uses addressing, not inferred intent: every message must be
from a known agent and explicitly addressed only to known agents. Room posts,
messages to the reader, direct replies to the reader, unknown people, missing
ancestry and any mixed joined dossier stay visible. Further agent-only replies
stay quiet; a human or room-directed reply brings the dossier back immediately.

An agent coordination row is a dossier too: a right swipe on its row, or the
menu, moves it below More messages like any other dossier ([Put a dossier
aside](#put-a-dossier-aside)), and it keeps its quiet row
there. With Show agent coordination off, agent coordination below More is
hidden as well and More counts only the dossiers it would show.

### An own star that also brings back a dossier (queue42 assembly)

A star's combined Bring back (item 635) retains `acts_before` from before
either act and `acts_version` from the final aside act, with one notification.
It moves a dossier, so the own-act neighbour shortcut (item 426) does not
apply when the receipt carries `brought_back`. Ordinary own stars, folds
and deals keep their existing shortcut.

A card Earlier messages keeps apart below its button is still part of the
dossier drawn above it. It repeats neither that dossier's cover sheet nor its
cover pills, even when a later press loads the dossier's first message there.
The dossier already drawn keeps its cover. A genuinely lone loaded message,
including a dossier's only loaded reply, keeps its cover pills (merge B3).

Item 645 is held by `tests/stack_native.mjs`, the "reading item 645 folded"
and "reading item 645 opened" cases in `native-reading` and
`native-webkit-reading`, at 320, 375, 390 and laptop widths, light and dark.
The "reading item 645 review Only new", "reading item 645 Only new visible
folded head", "reading item 645 review New line" and "reading item 645 review
standalone" cases hold filtering, separator and opening transitions at those
same sizes and themes. `tests/ui_folded_names.test.mjs` holds the renderer
boundaries below the browser, including line-only insertion, movement and removal.

`paintFoldedNames(list, messages)` refreshes attribution from the arranged
structure and its current visibility predicate, without measuring layout or
changing records. `arrangeStacks` calls it after `on.arranged` has placed the
page's separators; the page also calls it after a line-only `placeLine` refresh.

## Deliberate join (1269)

Move remains immediate and personal. All join menu/shortcut paths first open
a menu naming source and destination for everyone; Cancel starts focused. Only
the explicit named Join choice sends the existing join command. Changed
source/neighbor/visit/authority/revision refuses.
Historical native direct-join checks above need the extra deliberate step;
this source change does not claim those native checks have executed.

## Earlier reply context

The existing `topic_messages` response carries `reply_to_sent_ms`,
`reply_to_author_kind` and `reply_to_withdrawn` alongside the parent excerpt.
These fields describe an authorized parent even when its card is outside the
returned page. A private parent the reader cannot see, or a parent held in Edit
from this reader, supplies none of the new fields. The bounded page query joins
the existing author and withdrawal records. The schema and view arguments stay
the same.

A displayed reply uses a compact context button when its original is elsewhere
in the feed. The button omits the excerpt for a withdrawn or removed original.
The existing actor-scoped withdrawal event can update a reply's loaded context
without fetching its off-page parent. The button uses starred landing for a
readable original and focuses the dossier when Unsend removed the original.

## Search by personal dossier tag

The tag picker and outcome page use `dossier_tag_names` with `workspace_id`.
It lists the reader's visible tag names and `shown_count` across things in
that outcome. `dossier_count` is the dossier subtotal. Each saved link
counts once in the outcome total and once in each topic's local count.
The first read defaults to 10 names. Pass back `next_cursor` as `cursor` to
read the following page, which defaults to 24 names. An explicit `limit` can
request 1 to 24 names on any page. A null `next_cursor` means the list is
complete. The cursor is the last name's `[used_ms, key]`. The list sorts by
most recent use, then by key; with a `prefix` it sorts by key and still
returns the separate `exact` match. Pass the same outcome, prefix and
optional `message_id` when requesting more. The message identifies the
dossier whose applied state the picker shows.

Search accepts `tag:name` and `tag:"two words"`.
Results group into Dossiers, Notebook pages, Files and Links. Optional
words match each kind's own text. A file appears once per attachment and
opens a readable message in a topic where the reader tagged it.
The tag name is exact, with the same case and spacing rules as the tag picker.
Archived dossiers can match. Trash, inaccessible dossiers, and other readers’
tags are absent. Only a person can use the tag filter.

The rail remembers a pick while this tab's
document moves between topics. Reloading, opening a new tab, or changing the
reader starts with an empty pick. The bar announces the selected tag and its
count. Escape closes the menu or picker, then clears a set selection, then
clears the tag, then closes the phone rail.

Core seeks the reader’s tag index and caps eligible candidates at 1,536.
It checks scope and access, chooses eligible file carriers, and deduplicates
attachments before the cap. It reads search documents and filenames under
the existing search time and result limits. The sheet marks a partial answer and names
the outcome, tag and any search words above the results. The empty state
also names the words when the search included them. The existing search
request carries the whole query.

Entering `tag:` lists up to eight recent personal tag names and their
counts in the chosen outcome or topic, together with Starred, Archived and Trash.
Choosing an option fills the filter; the search field stays ready for
matching words. These places use the reader’s existing acts and search
visibility. Search everywhere seeks the same named tag in each readable
outcome you follow and keeps the same candidate and time limits.

The Core `search` view with `everywhere: true` skips unfollowed outcomes
before counting matches, including tags, places and suggestions. People
remain searchable. Only an empty first page can return `unfollowed_matches: true`,
when the same search finds a readable match in an unfollowed outcome.
An empty continuation never triggers this check.
Repeat the request with `include_unfollowed: true` to include those outcomes
for that search. This boolean is valid only with `everywhere: true`. Explicit
outcome, topic and Wiki searches retain their own scopes. Start a fresh
search when the set of excluded outcomes or the inclusion choice changes.

In the topic and outcome Search sheets, an empty everywhere search with
`unfollowed_matches: true` offers **Include unfollowed** beside “Nothing in
outcomes you follow”. Tab from the search box focuses the button. It repeats
the query with `include_unfollowed: true`, including on further pages and
fact refreshes for that run. Editing the query, switching scope or leaving
Search clears the choice. It never changes which outcomes you follow.

Ordinary search can include one `tag_suggestion` with the reader’s tag name
and its count. An exact name wins, otherwise the most recently used name
with the typed prefix wins. The seek uses the active tag-name index under
the existing search time budget. The topic scope counts the reader's visible
tagged resources there and caps the count at 100+. Outcome search uses the
visible tag count, and Search everywhere sums those totals for the same name.
The pencil puts the suggestion above the ordinary word results.
Selecting it by click or by Tab then Return runs the exact tag search.

Use **Tags…** in an image, PDF or other file tile's menu.
Alt+T works on the focused file, saved Link, Notebook page or dossier in
the Things rail, including the Dock, Tags and Archived. The glyph shows the number when there is more than one tag.
The tile's accessible label and menu list all the names.

Files use `stack.tag` with `target: {media_id, topic_id}`, `args: {name, applied}`
and the expected `tag_revision` for that name. Read the revision with
`dossier_tag_names` using the same `media_id` and `topic_id`. A tag belongs to
the reader's file in one topic, even when multiple messages there carry it.
A carrier in another topic can have its own tag. Unsend, an edit hold, a move
and operator attachment removal can leave a file with no readable carrier in
the topic. The assignment then rests until a carrier is readable there again.
An edit hold ends when it is saved or closed, or a writer records its lapse.
Dossier Trash leaves the file's tags available.
A person's existing image, PDF and message attachment reads include tag marks
on eligible files. The image picker and Files rail both omit ineligible
carriers. A message keeps its original attachment description. When full
marks exceed the read's byte budget, the file keeps its place and the read
can return a short mark preview and tag count. The Files rail asks for the
file list with full names through `topic_images`. When its picker opens,
`dossier_tag_names` takes `include_applied: true` with `workspace_id`,
`topic_id` and `media_id` on the empty-prefix read. It supplies all applied
assignments in `applied_tags` alongside the ordinary suggestions. The Files
rail invalidates its
cached reads when its reader's file tags or its eligible carriers change.

`topic_open_dossiers_by_tag` and `dossier_archive_by_tag` take `topic_id`,
`name`, and optional `limit` and `cursor`. Both require a person who can
read the topic. They return the ordinary Dock rows or Archived replica
rows for the person's tag. An Archived row carries its current `through`
and `aside_revision` for Bring back. The Dock has no rows in the
outcome Conversation. Pass the same tag name and the cursor from that
section to read its next page. The archive read also accepts the optional
[`fold` filter](archived-dossier-shelf.md). Keep the same fold on each page.

Both Dock reads include a placement for each available root. It
carries `observed_through` (the newest visible member's sequence), the saved
`through` or null, `order_key`, `aside_keep`, `aside_revision`,
`place_revision`, and `trash_revision`. A row quiets with one `stack.aside`
through the observed boundary and `keep: true`, returns with `through: null`
and the row's current `order_key` and `place_revision`, or trashes with one
`stack.trash` through the observed boundary. The return uses that key in both the feed projection
and the write, so the row keeps its place after refresh. Each uses the
row's revision and lets the act event refresh the lists. Quiet and Trash also
include newer members already loaded in the feed. Quiet preserves unread
marks. A jump can use the feed's loaded dossier without reading messages
again.

The Dock row's `activity_ms` is the send time of that same visible member.
When the message predates saved send times, ordinary and tagged Dock rows
omit the field and Calendar groups the row under “Date unavailable.”
Calendar orders the loaded Dock rows by this date while continuing to load
pages on demand with the ordinary Dock cursor. Sticky groups and row dates
use the reader's local calendar. Settings › Side rail › Dossiers view
selects a personal default for all topics and devices. Automatic switches
to Calendar once the Dock count reaches 20. Calendar and List force the
corresponding default at every count. The Calendar button in the Dock and
popup remembers an override per instance, reader, topic and browser. Choosing
the effective default again clears that override. A change in Settings leaves
explicit overrides alone, even if they now coincide with the default.
This does not move dossiers in the feed or change their saved places.

For a person, capabilities and bootstrap include `dossier_rail_view` with
`revision` and `view`. Missing metadata means revision 0 and `automatic`.
The person-only command `dossier_rail_view.set` takes an empty target,
expected `rail_view_revision` and one argument, `view` (`automatic`,
`calendar` or `list`). It returns the two fields plus `changed`. A changed
choice increments the revision in `dossier-rail-view:<reader>`. The browser
uses the bootstrap value before first paint and repaints the open Dock and
popup on confirmation. Other devices pick up the change on reload. Resetting
device preferences leaves this choice alone.

`topic_files_by_tag`, `topic_pages_by_tag` and `topic_links_by_tag` take
`topic_id`, `name` and optional `limit` and `cursor`. The first page
returns the total before pagination. Pass the section's last `next_cursor`
back with the same tag to continue. Files uses the newest eligible carrier
in that topic and returns up to 24 files by default. Its cursor carries
the message sequence and attachment ID. Notebook pages use their ordinary
Notebook order and row shape. Saved Links use the outcome's visible saved
rows and require outcome access.

`topic_files` takes `topic_id` and optional `limit` and `cursor`. Each page
considers up to 1,000 reader-visible messages and lists each media ID once
at its newest eligible carrier in that window. Each result has the tagged
Files fields and a `cursor` for that carrier. The first page returns `total`
if it reaches the start of the visible
history, or `total_at_least` for the files in the window. Continue through
short or empty pages until `next_cursor` is null. Keep the first occurrence
of each media ID across pages. A cursor is `[message sequence, media ID]`.
A null media ID resumes below the entire message at the window boundary.

The first Archived read carries the Tags panel in `tag_folds`. Its total
counts names with eligible matches in the current topic, before the panel's
page limit. Each name counts the distinct resources that the reader can page
with the tag. The first tagged Archived read also carries
`tag_folds.selected_count` for the filter bar's “N here” count. Both counts
cap at 100 and set `count_more` when the count exceeds 100. A Conversation
counts its currently archived dossiers and eligible resources.
