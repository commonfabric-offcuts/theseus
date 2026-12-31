# What waits for the reader

New and waiting signals on the page share one highlight palette. The outline
shows a filled question mark for a wait on the reader, with the count beside
it when Core supplies one. Plain unread and revision counts use neutral grey.
In the Dock, the unread marker shows its count when the dossier waits on
the reader and a dot when it is only new. The unread action still leads to the
oldest unread message, and its row keeps the count in the accessible name.

Unread counts come from the deliveries Core already keeps, plus the messages
a person has marked unread to come back to (below). A message is unread for a
reader while an eligible delivery to them is pending, or while they have it
marked.
Reading through it on screen, replying to it, thumbing it up (docs/thumbs.md),
or acknowledging it settles the delivery. Opening the message to read it
clears a mark, and so does the person's 👍 given on it, or their ✅ or 🚫 on
a go-ahead ask, which read it in one act wherever they are pressed, on the
card or its bar as well as in the Reader (docs/thumbs.md). A person's reply
(a post whose `reply_to` names the message, including one written in the
Reader about it) settles their own delivery of that message, in the same act,
when it is pending in an active group; it settles nothing else and clears no
mark. An agent's deliveries are the work it is woken for, which it acknowledges
itself with `delivery.ack` ([agent-cli.md](agent-cli.md)), so an agent's reply
settles nothing.

Signal also alerts a person named by another person if their sender is configured and the message is still unread in an open outcome.

## Messages between others

A person's pending delivery counts when the message names them, replies to
one of their messages, or names nobody and belongs to a topic or dossier
they started. Their own messages are always read. Core applies the same rule
to existing deliveries, including any still pending for a broadcast in
someone else's topic and dossier. An agent's pending deliveries continue
to be its work.

Quiet messages remain on the record without a New badge, number, dot, or
notification. An unaddressed message remains a full card. A message sent by
name to others, which neither names the reader nor replies to their message,
keeps its folded line (below). Core records the person's delivery of that
message already settled at send. Schema version 25 settled older deliveries
of that form.

A person who marks a quiet message unread has it counted, like any
mark: one more unread, holding the New line, until they open it to read it or
clear the mark. Reading through the topic leaves the mark, as it does
anywhere.

In the topic page, a message between others is one quiet line, such as
"aim-core to aim-ux: the wake check fails on…": its author, whom it is to, and
its first words, on one line that ends in an ellipsis rather than widen the
page on a narrow screen. The line uses the same preview as other folded
messages. A reply starts with its author's own words after Core's quote or
reply reason. The line is a button, reached with Tab like any
other: a tap, a click, or Enter or Space opens the full card below it, and
pressing it again folds the card away. The open card is a card like any
other, opened in the Reader by a click. A message between others that the
person marked unread stays folded; its line carries the Unread pill, and the
New line sits just below it. Pressing "New · older below" when the oldest
unread message is such a message opens it and gives its card the focus. The
page applies the same rule as Core, from the message's addressees and the
author of the message it answers, and only for a person: `/api/bootstrap`
says whether the reader is one (`actor_kind`, "human" or "agent"), and a page
an agent reads folds nothing, since the agent's messages between others are
work it is woken for. So what it folds is exactly what is never unread.

- `workspace_topics` items carry `unread` and `addressed`: the reader's
  pending deliveries and marked messages in that topic, and how many of the
  pending deliveries name the reader.
- `workspaces` items carry the same two counts summed over the outcome's
  topics.
- The `attention` view takes one optional argument, `workspace_id` (the
  outcome the page is inside; no membership is needed, since the answer is
  about the reader's own waits), and returns the reader's totals,
  `unread` and `addressed`, and `latest_addressed`: up to five pending
  deliveries that name the reader, newest first, each with its message, its
  topic, and `topic_readable`. A topic the reader can reach only as a
  participant, outside any outcome they belong to, counts in the totals and
  never names its outcome.
- `attention` also returns `waiting_on_me`, how many topics wait on the
  reader, because someone said so or because a message asked them (below),
  and `latest_waiting`: up to five of them, newest first, each with its `id`,
  `title`, `title_truncated`, `note`, `state_by` and `state_ms`, `said`
  (whether the topic's state names them) and `ask` (`{message_id, by,
  since_ms}` for the oldest unanswered ask, or `null`). A topic waits only on
  someone who can read it; whoever loses the topic is taken off its waiting
  list.
- `attention` also returns `waiting_outcomes`, `{count, here}`: how many
  distinct outcomes hold an unarchived topic that waits on the reader, however
  old the wait, and whether `workspace_id` is one of them (`false` when none is
  given). Inside an outcome the page's "← Outcomes" link carries a lit light,
  with "1 other outcome is waiting on you" (`count` less one when `here`), so
  a rail that shows only one outcome never hides an ask elsewhere. On the
  outcome's own page the light shows without the words, which screen readers
  still hear. The link paints only an answer read with that outcome's
  `workspace_id`: one read before the page knew its outcome says `here: false`
  and would count this outcome as another.

An archived topic is out of the outcome's list, and the browser lists archived
topics only behind the list's closed "Archived (N)" line, so it counts nowhere
else either: the outcome row, the totals,
`latest_addressed`, `waiting_on_me` and `latest_waiting` all leave it out,
save for a message sent by name to someone with no list of the outcome's
topics (below).
An outcome its owner archived or completed has every topic archived by the act
(docs/targets.md, "Archived and completed"), so its topics count as archived
topics do, and Bring back returns their counts.
Archiving settles nothing. `workspace_topics` with `archived: true` still
shows each archived topic's own `unread`, `addressed` and `waiting_on`, and
when the topic is unarchived its counts return everywhere.

A dossier the reader archived or moved to Trash contributes no wait to their
topic badge, Waiting on you, or For you. Counts use the same dossier placement
as the feed. A wait counts when its dossier is back in the feed, and the
Waiting on you link skips hidden asks to reach a visible one. A topic-level
wait someone explicitly set still belongs to the whole topic. The dossier's
cover and the Ask's answer state keep their recorded waits, and other readers
keep their own views of them.

The optional `browser_versions.for_you` on Live is the last content commit
that might have changed For you. Core keeps it across private drafts, stars,
unread marks, simple Tells that start a new thread and routine agent
acknowledgments. A concurrent notice or timer settlement always invalidates
it. Replies, edits, changes of authority and unclassified work invalidate it
even if the total stayed the same. The reader's own `reading` stamp remains
independent. Reading a linked Tell on another device can settle a manual
wait. The window checks reading changes even when a later star shares the
frame and the For you stamp stays fixed. A missing stamp or a new connection
restores broad refresh.

A browser can opt into `X-AIM-Draft-Echo: 1` for a private message reply
save. Only the fresh response can include a top-level `reply_commit_seq`.
It identifies an edit of the same nonempty text draft, in the same generation
at the expected revision, with only the draft and its existing writing
indicator affected. The number stays out of operation history and the
browser journal. Only the writing tab can match the very next Live commit
against that response on an uninterrupted connection. Reading and For you
must both be unchanged. An unmatched announcement waits at most 150 ms
for the response. Later edits, another tab, a gap, an intervening notice
or a reconnect follow normal refresh rules. Saving and the Saved indicator
still use the receipt. During continuous typing the device keeps its
recovery copy until a pause allows the usual cleanup checks to finish.

While the device is busy, each editor can replace its last waiting
recovery write with a newer complete draft. This includes deletions,
recipient changes and drafts with pictures. The write in progress always
finishes first. A different editor or an intervening journal operation
keeps its place in the queue. Reads, picture transfers, deletes, save
tickets, dispatch and receipts all keep that ordering.

The callers sharing a write wait for the same transaction and receive
the stamp of the copy that landed. If it fails, they all see the failure.
An edit already confirmed by the server can skip the device write.
Leaving a topic still waits for local recovery. Message edits also share
waiting input writes. Escape keeps the device lock until the last write
and any picture captures settle. Reopening in the same tab waits for
that lock. Done and repeated Save shortcuts wait for the request's
strict device transaction to commit before sending it.

The drawer preview and private question total can reuse a successful read
within the same live version and reader. The directory still reads its own
badges, and only the open drawer reads previews.

For you shows a yellow drop when a new wait enters the existing list after
the first read. Already counted dossiers, the reader's own acts, and release
notices do not create drops. The drop lands on the counter or the folded
window's yellow New badge. The phone header shows a drop while the sheet is
closed, and opening the sheet or a closed desktop window plays up to three
arrivals from the current scope. A hidden tab uses its existing refresh to
catch up when shown again. Reduced motion uses a single brightness pulse.
Rows and accessible totals use the existing read immediately. The arrival
effect uses one overlay with up to three reusable marks, and its visual count
steps on contact. A wait that arrives after a fall begins goes into the next
batch. The animation makes no additional reads and does not move the feed.

On desktop, press the For you title to fold or reopen the window. Drag the
header to move it or the strip above the header to resize from the top.
The bottom edge stays put. Focus the strip and use Up or Down for 24 px
steps. Double-click to use the available height or return to the previous
height, even after a reload. The strip and corner grip share the height
saved on this device.
The corner button and Escape minimize an open window and close a folded
bar. After the last answer is saved, the window folds or the phone sheet
closes in about 600 ms. A new ask or an open reply keeps it open. The
phone sheet still has its own Close button.

In the For you window and phone sheet, each wait shows up to three distinct
links, then up to three pictures, a count of any additional pictures, and
named file pills. A payload's own link comes first. The strip uses the message
that delivered the payload or the message the wait points to. It reserves
each picture's space while loading.
The card uses the existing message source read after paint and only while the
card is visible. An edit or file removal invalidates the displayed source.
Links and attachments open with the usual message controls.

A person sent a message by name keeps reading that message after they lose
its topic, but can no longer read through the topic; `topic_readable` is
false, and they settle it with `delivery.ack`. When the topic is archived, a
message sent by name stays in the totals and `latest_addressed` of anyone who
is neither the outcome's owner nor a member: someone who lost the topic, or a
participant from outside the outcome. No list of the outcome's topics, archived
or not, ever held the topic for them, so attention is the one place they can
read and settle it.

A list view counts only the topics or outcomes on its page. The topic list
finds each topic's subscription group by its key, so its cost follows the
page; the outcome list starts from the reader's eligible groups, indexed by
recipient, so its cost follows the number of topics with something pending.
A subscription group keeps its own pending total. The one direct group per
reader is found by its key and counted row by row, so that part of every
count follows the number of pending messages that name the reader.
`latest_addressed` reads the newest five of them in index order, passing over
any in archived topics of outcomes the reader owns or belongs to.

Topic rows, folder rollups and outcome counts include `rail_badges`. Its
`asks` is the sum of the row's current `wait_counts`. Its `replies` counts
pending direct replies to the reader's own messages, excluding Asks already
counted, individually snoozed cards and replies at or before a current
archive or snooze boundary for that reader.
`oldest_reply_id` and `oldest_reply_topic_id` name the first eligible reply
in message order, or are both null. The original topic `asks` records,
`unread`, `addressed` and `needs_you` keep their meanings.

The outline paints the Ask count in yellow, or the direct reply count in gray
when there is no Ask. The gray badge opens the oldest matching reply. An
unread item without an Ask or a direct reply shows the left half-dot alone.
The additional read uses the pending group and topic index and resolves
dossier roots only for candidate direct replies.

Each waiting row keeps a copy of its topic's state time and archive flag, so
what waits on a reader is read from one index on (reader, archived, state
time). `waiting_on_me` counts topics with a visible Ask or an explicit topic
wait. When a dossier is archived or trashed, another visible Ask can represent
its topic. `latest_waiting` orders those topics by the resulting wait time and
loads the titles for the newest five.
Schema version 12 adds those copies; the upgrade also drops any waiting row
for someone who had already lost its topic, and stepping back keeps the rest.
The first form of that upgrade timed messages without adding the copies, yet
stamped its databases 12. The store knows such a database by its missing
waiting index and refuses to open it; `bin/aim-next-admin migrate` finishes the
step, and finishes it before stepping back too.

## Asked, and waited on

A message sent to someone by name says whether it asks or tells them
([agent-cli.md](agent-cli.md#asking-and-telling)); an agent must say which,
and a person's message that says neither is a tell. An asking message makes its
topic wait on each person it asks, in the same act that sends it. An eligible
reply to that Ask clears its wait on the person who replied. If their reply
is itself an Ask to the original asker, it gets its own wait and the original
Ask stays open. Older writing retains its recorded effect. A person's 👍 on
one ask to them answers that ask alone,
yes, and taking the 👍 back makes it wait again ([thumbs.md](thumbs.md#a-thumbs-up-answers-an-ask)).
A person's whisper that replies to one ask to them, sent to the agent that
asked it, answers that ask alone in the same way (item 307,
[whispers.md](whispers.md#what-a-whisper-counts-for)): the ask stops waiting
on them and "Waiting on you" goes out. The whisper stays between its two;
everyone else sees only that the wait ended. A whisper that replies to
nothing, to a message that is not such an ask, or to an ask sent to someone
else, answers nothing, and neither does a whisper to anyone but whoever asked.
Agents asking agents wait the same way. Asking yourself waits on nobody, and a
tell waits on nobody.

There is one record of who a topic waits on: a row per topic and person in
`topic_waiting`, which holds either reason or both. `said` is a wait someone
gave with `topic.update` (the topic's state is waiting and names them);
`ask_message_id` is the oldest ask to them there that they have not answered,
so the wait shows how long they have been waited on. The row lives while
either holds, and ends with neither:

- a reply in the topic clears the ask and leaves a said wait as it was;
- a person's 👍 on the ask the row holds, or their whisper replying to it to
  whoever asked, moves it to their next open ask there, or clears it, and
  leaves a said wait as it was; taking the 👍 back puts the ask back when it
  is older than the one the row holds, unless they answered it meanwhile;
- the next open ask passes over every ask the person has answered alone, by
  their 👍 or their whispered reply, and an ask an open record still holds
  waits whatever they write ([targets.md](targets.md));
- `topic.update` changes only what was said: a new state ends the said waits
  and leaves each ask, and naming someone already asked makes the same row
  said as well;
- a second ask to someone already asked keeps the first;
- losing the topic ends both.

The row's order time is the state's time while it is said, else its ask's
time, so `latest_waiting` lists asks and said waits together, newest first,
from the same index, and `waiting_on_me` counts each topic once. An ask does
not change the topic's state. Topic reads keep `waiting_on` as the said list
(the one `topic.update` edits, so the state form never turns an ask into a
said wait) and add `asks`: `[{actor_id, message_id, by, since_ms}]`, one per
person asked, in actor order. For question navigation (372), `topic` and
`workspace_topics` expand the actual reader's `asks` to every eligible message
ask in the topic; other people's asks remain oldest-ask summaries. The
outcome light counts those same eligible identities, including all open
Conversation asks, rather than counting `topic_waiting` rows.
`workspace_topics` items carry both. A change of
kind `waiting` reaches each person a topic starts or stops waiting on.

In the web app a reply to someone tells them unless the writer ticks Ask,
which shows in the Reader once the reply names someone and goes when the last
name does. Writing that starts with @names of the topic's members is sent to
exactly them, in place of the author a reply answers: Core records them as its
addressees when it freezes the writing, so they are the ones it asks or tells
and the ones it is for, and everyone else reads it as a message between
others (docs/reader.md, "Naming who a message is to"). A topic row is marked "Waiting on …" while anyone is said or asked,
whatever its state ("Ready for review · waiting on …" when it is ready), and
the mark's title says who asked whom and since when. The "Waiting on you" list
gives each topic's ask the same way and leaves out a state that was not said.

Schema version 14 adds `messages.intent` and, on `topic_waiting`, `said`
(1 for every row from before) and `ask_message_id`. Stepping back to 13 is
refused while any message asks or tells or any row holds an ask.

## An ask that holds work

An agent's ask can name the one pipeline piece, or the one release, of its
topic's outcome that cannot go on until it is answered: `message.post`'s
`args.blocks`, `{"kind": "piece", "ref": "p-…"}` or `{"kind": "release",
"ref": N}` (`post --asks A --blocks piece:p-…`). Core records it in the act
that sends the message, in `message_blocks` (one row per message, kept as
written), and refuses the whole post, sending nothing, when the message does
not ask (`BLOCKS_NEEDS_ASK`) or the reference is not a piece in Now of that
outcome's pipeline or the release being put together there
(`BLOCKS_UNKNOWN`). `topic_messages` items carry `blocks: {kind, ref}`;
messages without it carry no field and read as before.

Nothing more is stored about whether it still holds anything. It holds for
as long as it waits on someone by the rule above: the topic waits on them
from an ask (its `topic_waiting` row), and this ask is not answered, by their
writing in the topic after it, their whisper replying to it to whoever asked,
or their 👍 on it (in a conversation, its `conversation_waits` row). So a
reply, a whispered reply or a 👍 that clears the ask clears every place below
in the same act, and taking the 👍 back puts them back.
Archiving the topic answers nothing, but an archived topic counts nowhere
(above), so while it is archived its asks hold nothing in any of the three
places, and unarchiving it puts them back.

- `attention` adds `blocking`: the reader's blocking asks that still wait on
  them, in unarchived topics, in the one order every list of blocking asks
  keeps (a release's first, then a piece's, newest first within each),
  at most 5, each `{message_id, topic_id, title, workspace, by, since_ms,
  line, blocks}`, `blocks` being `{kind: "release", release: N}` or `{kind:
  "piece", piece_id, items}` and `line` the ask's first line.
- The outcome light's `short` and `lead` keep kind `asks` and add `blocking`
  (`"release"` or `"piece"`, what the first of `blocking` holds), and its
  facts list the blocking topics' asks first, in that same order, so the
  card's first question is the one the lead names
  ([outcome-light.md](outcome-light.md)).
- Each open piece in `pipeline` carries `held`: `[{message_id, topic_id, by,
  since_ms, waiting_on, line}]`, newest first (the same order), `waiting_on` being whoever has
  not answered yet ([pipeline.md](pipeline.md)).

On the Outcomes home, "Waiting on you" lists each blocking ask above every
other question, labelled "Blocking a release (release 44):" or "Blocking a
piece (item 259):" before its topic's link, and its topic is not listed
again below it. The link opens the topic, as every row does.

Schema version 36 adds `message_blocks`. Stepping back to 35 is refused once
any ask has named what it blocks.

## Work observed

One server rule says whether anyone is seen working on a topic
(`aim_next/work.py`), and it is read for each reader: work is observed when
someone other than the reader posted in the topic or took a hosted turn in it
within the last hour, or when the topic waits on someone (said or asked). The
reader's own posts and turns are never work they observe, since what they did
themselves is no news to them: a topic where only the reader has written shows
no dot. A hosted turn is in a topic when it was handed deliveries from
that topic; its activity is when it was handed and when it completed. A turn
that failed, was interrupted or was lost adds nothing when it ends. Theseus
sees only work that leaves a trace in it, so nothing says that nobody is
working: a topic without observed work reads "no activity seen since" the last
activity by others, or "no activity seen" when nobody else has done anything.

Topic reads and `workspace_topics` items carry `work`: `{observed, seen_ms, by,
how, waits}`, where `seen_ms`, `by` and `how` are the latest activity by anyone
but the reader, and `how` is `posted` or `turn`, whichever was later. Each fact
is one keyed row per topic: the latest message, and the latest one by someone
other than its author, through `topic_summaries`; the latest turn, and the
latest by someone other than whoever took it, in `topic_turns`; the waits in
`topic_waiting`. Of each pair the reader takes the first unless it is theirs,
and then the second, which is someone else's. So however many times in a row
the reader has posted, their read never walks back past those posts: a page of
topics costs one lookup per topic on it, whatever their history. Each post
keeps the pair in the same update as the summary: the previous latest message
becomes the latest by someone else unless the same author wrote it. The value is
worked out when the page is read: a row read at 9:00 that saw activity at 8:30
still shows it until the list is read again, and its title always gives the
time. A turn's start or end does not itself make the list read again; the
posts a turn makes do. A hosted turn raises its topic's `activity_ms`, as a
post does (version 26), so the list's order, the ring and the outcome light
(docs/outcome-light.md) read the same activity. Being in the pipeline's Now is
not work by itself: an item in Now is worked on when its piece's topic is.

In the web app a topic row with observed work carries a small hollow ring in
the quiet text color (`--muted`) and nothing else. It was the filled accent
dot that presence and unread use, beside the unread count, so it read as
unread. While any row has the ring, a key under the topics
says in words what it means: "Posted in or worked on in the last hour, or
waiting on an answer", the rule above as the reader sees it (their own posts
and turns light nothing, so what lit a ring was someone else's), in the words
of the outcome page. It shows at every width, since a phone
shows no title; the key is hidden from screen readers, which hear each row's
own words. Every row's title and screen-reader text say what was seen:
"Activity seen <time> (<who> posted)", "No activity seen since <time>", or
"No activity seen". A waiting row's words begin with what its pill says,
"Waiting on you · last activity <time>", and say "Waiting on someone" only
when the server counts a wait the row does not name.

Schema version 15 adds `topic_turns` (the latest turn per topic) and
`hosted_turn_topics` (the topics each handed turn holds). Stepping back to 14
is refused once either holds a row.

Schema version 24 adds `topic_summaries.other_message_id` and
`topic_turns.other_ms` and `other_by`, the latest message and turn by someone
other than whoever did the latest. The upgrade works them out from the
messages and from each handed turn's topics, with when it was handed and, if it
completed, when it ended; stepping back to 23 drops them and loses no record.

## Marked unread

A person can mark a message unread so that they can come back to it. The mark
is theirs alone, durable, and counted as one unread message; it changes no
delivery, schedule or wake, so it never sends a notification or wakes anyone.

Core keeps one row per person and message in `message_marks`: the message's
topic and sequence, which follow the message when its dossier moves, and a
`revision`. The revision is the whole state: an odd revision means marked, an
even one means not marked, and no row means revision 0. Every change adds to
it and rows are never deleted, so a revision is never reused. Schema version
13 adds the table and an index on (person, topic, sequence) over the marked
rows. Stepping back to 12 is refused while any row exists, cleared rows
included: dropping them would restart revisions at 0, and a stale clear could
then remove a fresh mark.

### `message.mark`

- `target`: `{message_id}`. `args`: `{marked}`, true or false. `expected`:
  `{mark_revision}`, required, beside the captured authority.
- It needs access to the message's topic; otherwise it is a recorded
  `FORBIDDEN` (a message sent to someone by name after they lost its topic
  can be read but not marked).
- Every new operation is fenced: `expected.mark_revision` must equal the
  current revision, or the answer is a recorded `REVISION_CONFLICT` whose
  `current_versions.mark_revision` names the current revision, and with it the
  state. A retry of the same `operation_id` returns its original receipt and
  applies nothing.
- When the fence holds, marking from a not-marked revision r makes r+1.
  Marking an already marked r makes r+2: a renewal, so an open that saw r can
  no longer clear the newer reminder. Clearing a marked r makes r+1. Clearing
  a message that is not marked answers `changed: false` and writes nothing
  but the operation's receipt: no mark row and no change row.
- The result is `{message_id, topic_id, seq, marked, mark_revision, changed}`.
  A real change writes an actor-scope change of kind `mark`, keyed by the
  message at its new revision, and `affected` names the same.
- Mark and clear (and Undo) are the one command. A request that reaches Core
  late carries the revision its sender saw, so it is refused after any newer
  mark or clear: a delayed mark at 0 cannot bring back a reminder that was
  marked and cleared meanwhile, and a clear at r cannot remove a renewal.
  A stale sender reads the current state before offering a new act.

### Counting a mark

A marked message adds one to `unread` in `workspace_topics`, `workspaces` and
`attention`, and never to `addressed`, `latest_addressed` or
`capabilities.attention.after`. A message the person wrote is never unread for
them, so a mark on one of their own messages counts nowhere: not in these
counts, not in the `marks` view (so no Unread pill and no marks line), and not
on the New line; `editor_state` offers no mark for it, so the Reader shows no
Mark unread button there. `message.mark` still records it. It counts only while the person has no
eligible pending delivery for the same message (pending in an active group,
which the delivery terms already count), so a message is counted once.
Leaving a topic cancels its subscription group and leaves that group's pending
rows uncounted, so a marked message there counts through its mark: marking,
leaving and rejoining shows one. Acknowledging a delivery leaves the mark, and
the count stays at one.

A mark follows the same scope as the rest of the count: a topic page counts
its own topics, archived or not; outcome rows and totals leave archived topics
out. A mark in a topic the person can no longer read lies dormant, uncounted,
and counts again if they regain the topic. The count reads the person's marked
rows through their index and probes each for an eligible delivery, so its
cost follows the person's marks, not history.

Reading through a topic and `delivery.ack` settle deliveries only; they never
clear a mark. A 👍 given, and an answer to a go-ahead, settle the delivery and
clear the mark together (docs/thumbs.md), with the same next revision and
`mark` change as `message.mark` clearing it.

### Reading marks

- `editor_state` carries `mark: {marked, mark_revision}` for a message by
  someone else whose topic the person can read, and `mark: null` for any other
  reference, the person's own messages included.
- The `marks` view takes `{topic_id, cursor, limit}` and needs topic access.
  It lists the person's marked messages by others in that topic, oldest
  sequence first:
  `items: [{message_id, seq, mark_revision}]` and `next_cursor` (the last
  sequence returned, or `null` at the end). `cursor` is an exclusive sequence
  lower bound; `limit` defaults to 50, at most 100.
- A mark changes no topic version, so `topic_messages` and topic freshness are
  untouched; other pages learn of it from the commit announcement and read
  `attention` and `marks` again.

### Marks in the page

- The topic page keeps, for each message, the highest mark revision anything
  told it: every page of the `marks` view, an open's `editor_state`, a
  receipt, a refusal's `current_versions`. A mark the page knew before a
  `marks` read began and that read no longer lists has been cleared since.
  It reads the marks on opening and returning to the topic. When a change
  calls for new marks, the page schedules a background read. Unread counts
  and the other topic lists can proceed while that read waits or retries.
  A direct retry after a refused mark still runs in the foreground.
- Loaded cards show an Unread pill beside the author. When the person has
  marks in the topic, a line says how many ("1 message marked unread") and
  its Read it opens the oldest one in the Reader directly by its source,
  however old; after it clears, Read it names the next.
- The Reader's Mark unread button (pressed: Marked unread) marks and clears
  the message it shows. A refusal adopts the revision Core names and says so.
  Each request is kept per message, state and revision, and sent again as it
  was until Core records an answer.
- Only reading clears: a card's click or keypress, or Read it, and the
  person's 👍 or go-ahead answer, which Core clears in the same act; the
  page learns that revision from the act's result (`mark_revision`) before it
  paints the card. A card's click, keypress or Read it
  captures the revision the page knew for the message, and the open sends a
  clear fenced on it only when the open succeeded with the source whole and
  the message still marked, it is still the one shown, and the page is in
  front; a page in the background sends it when shown again, if the same open
  is still shown. An open that is superseded, closed, cancelled by Escape
  before the Reader shows, or under way while the page leaves sends none, nor
  does any other open (a Reader step, the Notebook, a correction). A mark
  renewed while the open was under way survives, as its revision moved on.

## The New line

When a topic opens, the reader sees a red line marked "New above" just below
the oldest message they have not read. Its job is to keep them from missing
anything. Messages are listed newest first, so everything the line sits under
is either newer than that message or that message itself.

Read is exactly what the counts above hold. A message is unread while its
eligible delivery to the reader is pending in an active group or while they have it
marked unread; reading it on screen, opening it in the Reader, replying to it
or Mark read settles its delivery, and opening it, or a 👍 or go-ahead
answer given on it, clears a mark. The
server's answer, the unread counts and the Unread pills never disagree, and
they follow reading live.

The line is placed from that answer when the topic opens and when the reader
presses Mark read in this page. During the visit it never jumps to a new
place while they read; it is a marker of where they were, not a count.

However little of the page follows it, the line can be scrolled to the top
of the window with every message it is under wholly above: while a line
shows, the page ends with as much room after its last part (the Notebook)
as the window lacks below the line's top. Once no line needs it (none in
the feed, or one faded once nothing holds it) or the line needs less (it
moved up, under a newer message), the room keeps what the reader's view
reaches past the Notebook and no more, so the page never gets shorter
under their view: the message they opened from the top of the window is
where they left it when the Reader closes. As they scroll up the room goes
with what the view no longer reaches, and it never comes back, so a reader
who has read everything is left no blank window after the Notebook once
they scroll away. It never grows either: what the view reaches only
lessens the room already kept, so pushing down at the page's end, or
resizing the window there, leaves the page as long as it was. The room
comes after everything else on the page, so nothing in the feed moves
(`web/line-room.mjs`). Since item 465 the topic's Team is in the header
rather than after the messages, and without the room a short window ended
with the oldest unread message still showing above the line.

For the line, a message is read when the reader opens it or answers it, not
while they scroll past it. So the line holds while a message at or above it
is unread, or while this page has read one on screen since the line held and
the reader has not acted on it since. Acting is opening a message at or
above the line in this page's Reader, replying (a message of their own
arriving in the topic, from this page or another), or pressing Mark read in
this page. Once neither holds it, it fades out where it is:

- Reading on screen, here or in another tab, never moves the line up, and
  reading on screen in this page never fades it: the cards it reads stay
  above a line that shows them as new. When the reader opens one of them, or
  any message at or above the line, in the Reader, replies, or presses Mark
  read, and nothing at or above the line is unread, the line fades out in
  place, a short opacity transition (none when the reader's system asks for
  reduced motion). Read in another tab or device, where this page did not
  see it, it fades as soon as nothing at or above it is unread. It keeps its
  space, so nothing below it shifts, and once faded it is inert: no pointer,
  Tab or screen reader finds it, and reading on screen never brings it back.
  The same answer drives the counts, the Unread pills and the fade, read
  after each announced commit; no timer is involved. Opening the topic again
  places it afresh: under the oldest message still unread, or nowhere.
- What this page read on screen is each range of cards it saw on screen
  while the line held that reaches the line, counted from the moment it saw
  them, so an act releases every card seen before it, even one whose report
  goes out after the act (reports leave one at a time). A range stops
  holding only when its report is known to have settled nothing: Core's
  receipt for the report that carries it says it was committed and settled
  no delivery (read already, here or elsewhere), or the range was already
  reported or waiting to be, so cards still on screen after an act do not
  hold the line again. So a first screen another tab had read already holds
  nothing. A report whose answer is lost (the connection drops, a phone puts
  the page in the background, the server restarts) keeps its range: the
  page cannot tell an answer lost after Core recorded the report from a
  report Core never saw, and in the second case its cards are still unread,
  so keeping the range costs nothing. The message the Reader shows is reported
  read too, but showing it is an open, an act, never a range read on screen,
  however it came to show: stepping with the Reader's arrows, a message that
  arrived while the Reader was open, or a message's link. Its report goes out
  after the open, while the message is still unread, and holds nothing.
  `TopicViews` in `web/topic-views.mjs` keeps it (`held`, `sighted`, `seen`,
  `acted`, `opened`), with each report's receipt from `ReadThrough.seen` in
  `web/read-through.mjs`. `tests/new_line_native.mjs` checks it in Chrome for
  Testing (the release check's `native-colors`), and the release check's
  `native-webkit-new-line` (`tests/webkit_native.mjs --new-line`) runs the
  same checks of the line staying in Safari's engine.
- A message that arrives during the visit lands above the line and is shown
  as new there; the line stays where it is, holding it, so it does not fade.
  A message marked unread at or above the line holds it the same way.
- The line moves during the visit only to show more unread: a message marked
  unread further back than the line (here or anywhere) moves it down to just
  below that message, and a message that arrives, or is marked unread, while
  there is no line or the line has faded brings the line just below it. A
  faded line never fades back in where it was: its words, "New above", would
  then claim messages the reader has read.
- The reader's own Mark read in this page (pressing Marked unread in the
  Reader) places the line afresh at once, wherever the oldest unread message
  now is; when nothing is left unread, the line fades where it is, whatever
  this page read on screen. So does their 👍 in this page on a message it read
  (the thumb's result says `settled`: it settled a delivery or cleared a
  mark); a 👍 on a message already read moves
  nothing. A 👍 given on another page or device is reading there. Their own
  Mark unread is a mark like any other: it moves the line only when the
  message is further back. A mark cleared in another tab, or by opening the
  message to read it, leaves the line where it is, faded once nothing holds
  it.
- "More new below" (below) fades the same way when the message it leads to is
  read elsewhere, and More messages comes back in its place.
- An ask to the reader that they have read is past the line once it is placed
  again. The topic still waits on them ("Waiting on you") until they answer;
  the line is only about reading.
- The reader's own messages never hold the line: they are never delivered to
  them, and a mark on one counts nowhere, as above. A delivery left pending by
  a subscription that leaving the topic cancelled is not unread either.

`topic_messages` returns it on every page, in either direction, as
`oldest_unread`, `{seq, id, sent_ms}` or null, with `commit_seq`, the commit the answer
reflects (the view reads in one transaction). The `topic_unread` view takes
`{topic_id}`, needs topic access, and returns `{topic_id, oldest_unread,
commit_seq}`. Reading, marks and replies change no topic version, so a page
keeps the answer with the highest `commit_seq` it has seen, from either view.

Finding it does not read the topic. Each delivery keeps its topic, copied from
its message, and an index on (group, topic, delivery) over the pending ones
gives a group's first pending delivery in the topic; deliveries are queued in
the transaction that writes their message, so that is the oldest message the
group holds unread. What counts is in two groups at most, each found by its
key: the topic's active subscription group, which is the reader's current
participation's, and the reader's one direct group. Rows that a subscription
cancelled by leaving left pending are in other groups, so they are never read,
however many there are. The reader's marked index gives their oldest mark in
the topic that the counts count, passing over only marks on their own messages
and marks on messages a pending delivery counts already. Each read stops at its first
row, so the cost does not grow with the topic, other topics, what the reader
has read, or what they left pending by leaving.

Schema version 18 adds each delivery's topic (copied on upgrade from its
message) and that index. Of what version 16 kept for the line's first form,
which followed replies, it drops the index of each message's replies, which
nothing reads any more. It keeps the reply horizons as the record of who has
written in each topic, which decides who may say where a topic stands
(docs/agent-cli.md, `state`): every author has a row in each topic they wrote
in, its `seq` one past their newest message there, set on upgrade and by each
post. Stepping back to 17 drops the column and the index, puts the reply
index back and works the horizons out again from the messages, so no record
is lost and version 17 code finds its line as before. Version 25 replaces that
index with the one on (group, topic, delivery), gives any delivery kept
without a topic its message's topic, and the store refuses a new delivery
without a topic, whatever writes it. Stepping back to 24 puts the version-18
index back.

The page keeps the newest answer as said above, and reads `topic_unread` again
after each announced commit (beside its rails),
and after the reader's own Mark read. Its first answer places the line, and
so does the first answer to a read asked after Mark read;
any other answer moves it only to show more, as above. When that read fails,
it is owed like any read after a commit, and the next read asked after it
places the line instead. When an answer read at a later commit has already
come in (the reader read on screen meanwhile), the line is placed where that
later answer says. The page draws the line under its message's card when the
card is loaded. The line is text ("New above": in a newest-first list the
messages the reader has not read are above it), with no message identity, in
the alert colour, so nothing that looks for cards finds it. Its label is an
element of its own (`.new-line-label`), apart from the time the line shows
after it. Wherever the line moves, a repaint keeps the card the reader is
looking at where it was.

The line says "New above" and when that message was sent, from
`oldest_unread`'s `sent_ms`, as every time on the page is shown
(docs/times.md): "New above · 4:40 AM", "New above · Yesterday 9:12 PM". The label and the time are separate spans, and the
time's title keeps the date. A message from before times were kept (`sent_ms`
null) gets the label alone.

When that message is further back than the page has loaded, which is when the
reader is most behind, the line sits at the bottom of what is loaded and reads
"More new below" and the time, saying which way the unread messages lie ("New
· older below" read as new above and older below, the opposite of what it
meant). There it is a button, framed and filled as the page's
other buttons are: pressing it, by pointer or keyboard, reads older pages one
after another, as More does, until that message's card is loaded or no older
page is left, and then gives that message the focus, with the line in its true
place just below it; once on screen the message is read, and the line stays
there for the visit. While it shows, it is the one way to load older messages:
More messages, which sat just below it doing much the same, is hidden, and
comes back once the line is in its place. A read that cannot go on (a review
pending, or a refusal, which the page reports) ends it with the line still at
the bottom. When no older page is left to read, there
is nothing the button could load, so no line is drawn. A message among the
loaded ones that has no card on the page has no line.

The page keeps what sits at the window's top edge at the same height on
screen, at the top of a topic as well as further down. A message or reply
arriving above it is absorbed by scrolling in the same frame. The same hold
covers later height changes owned by that recorded arrival, such as its
picture finishing loading. Unrelated layout does not acquire that hold.
Page-made and personal scrolls become the new reading place immediately;
the sheet, Reader and composer never trigger arrival compensation.

A message arriving above the window leaves a solid, shadowed "New above ↑"
pill centred over the message column. It sits 8px below the phone header
tabs as they scroll and pin. On desktop the gap is 12px from the pinned
bar or the top of the window. Browsers without CSS anchors measure
the phone tabs in the existing layout and scroll handler.
Pressing it scrolls to the new message. The pill goes away once the
reader reaches it, or scrolls up past it. It offers arrivals from others,
not the reader's own sends or older messages loaded with More. Opening a
message, sending, New, More and the keys still move the view as the reader
asks. A field being typed in and the New message composer keep their own
holds. With More messages, or the line's
"More new below", first on the screen, the older messages it loads come in
where it was, under the last card shown before, and the New message composer
resting above More goes down with More to the list's new end.

A new message being written in the New message composer resting among the
messages stays where it was on screen as messages arrive above it, including
one that makes the page shorter: a reply taking the place of its stack's taller
read latest reply (docs/reply-stacks.md). Where the page is scrolled less than
what above it shrank, so that no scroll can hold the writing, the message list
keeps the difference as room just above the composer, between what changed and
the writing, until the next arrival, which gives it back and keeps only what it
needs (`web/app.mjs`, `keepListAnchor` and `holdRoom`). A card held after a
shrink that scrolling cannot absorb keeps the missing room at the list's
top in the same way; the next hold gives it back and keeps only what it needs.

## In the browser

The page reads `attention` in the foreground on opening, reconnect and
return to visibility. Each live commit carries the reader's unread,
addressed, waiting topic and waiting outcome counts, the newest pending
direct delivery number (`after`) and two opaque markers. One covers visible
waits and the first five blocking asks. The other covers the five visible
Sent rows, including topic access, title and message revision. A change to
any of these requests a background read, even if a replacement leaves the
count unchanged. Older feeds without usable hints still refresh on content
or reading changes. Only the authorized view can raise a notification or
advance the page's delivery number.

Each page keeps at most one read in progress and one pending refresh for
attention, and independently for the open topic's personal `marks`.
Background refreshes for each start at least one second apart. A busy or
failed attempt keeps the last result and retries on the same timer. A
foreground request can interrupt a background read and takes the next
turn immediately.

In an open topic, private mark changes identify their topic while the reader
can open it. A move of a marked dossier invalidates both lists for the owner
of the mark. If a clear and move arrive together, the original topic also
checks the changed message against its local marks. That lets it drop the
mark even if the change now names a different topic or hides the destination.
Unrelated message actions and delivery changes leave marks alone.
Full reads still recover missing baselines and interrupted change windows.

The tab title carries the unread total, and each topic and
outcome row shows its count, marked when part of it names the reader; the open
topic's row carries the count its list read for it. A visible page reloads its
outcome and topic lists after each commit, on topic pages as on outcome pages
and beside a new topic or outcome, keeping the rows loaded with More; a hidden
one reloads them when shown again.

On the Outcomes page, pressing an outcome's unread count opens the first
unread topic in the reader's outline order at its oldest unread message
(item 683). The topic lookup starts on the press. The open outline topics come
first, followed by Done and then Build topics in the right rail's order.
Clicking the rest of the row opens the outcome home. Return on a row with a
count follows the unread shortcut.

In the left outline, the topic title, unread dot, Ask pill and Return open
what is waiting on the reader first. Otherwise they open the oldest unread
message or, if all messages are read, the newest one. Starred rows use the
same order within the selected dossier. A direct-reply count still takes
the reader to that reply (item 2047, [rails](rails.md)).

The outcome page's topic list and the right rail's Build rows still open
the oldest unread message when the reader presses the unread count
(`?topic=T&at=unread`, docs/links.md). In the outcome page's topic list,
pressing the rest of a row with unread messages makes that same landing
(item 1174). The page reads
older topic pages as needed to reach the message and its dossier. In an open
dossier the landing expands the earlier row as far as the message. In a closed
dossier the landing shows just the target among the hidden messages and keeps
the chevron and saved level closed (item 802, docs/reply-stacks.md, "Earlier
messages"). The target comes into view whole with the keys on it. On a phone
the drawer closes first. The "More new below" button follows the same
disclosure rules.
These explicit reading acts capture the message's unread-mark revision before
loading its older pages and clear only that revision once the card is shown,
focused and on screen. A mark renewed while loading survives; a background
page waits until shown, and leaving the card cancels that waiting clear.
While the landing loads pages, intermediate card positions report no reading;
on-screen reports resume at its destination, leaving newer unread messages for
the next press rather than consuming them on the way to an older mark.
The phone's open outline drawer makes the topic inert: no card behind that
drawer reports reading, even if a redraw places it inside the viewport.
Reading it on screen settles its delivery, and the count goes. The count's tooltip says "Show the oldest
unread message", and on a phone it answers a finger 44px each way. The count and
the message it leads to are one rule, written once and read by both: a delivery
pending in one of the reader's active groups (`SUBSCRIBED` and `ADDRESSED` in
`aim_next/topic_reading.py`) or a mark (`MARKED` in `aim_next/marks.py`), which
`_unread` counts, `_oldest_unread` names and a page's cards mark unread. So
while a topic's count is above nought its oldest unread message is one the
reader's own pages of the topic reach, and what the reader cannot reach (a
topic they left, a whisper between others, another reader's delivery) is never
counted. `tests/test_new_line.py`, `CountLeadsThereCase`, holds the two
together, and `tests/stack_native.mjs`, "reading unread count one press lands",
presses it.

Outcome pages list the newest messages sent to the reader by name. One in a
topic they can open links there, where reading it settles it; one in a topic
they have lost shows its words and a "Mark read" button. A Mark read that is
refused or whose answer is lost says so in the page's status, and the list is
read again either way.

A message that names the reader raises a system notification when it arrives
while the page is in the background, once the person has allowed
notifications. The page asks only when they press "Turn on notifications".
Delivery numbers only grow, so the page announces only deliveries newer than
any it has already seen: what was already waiting when the page opened is never
announced, even when it first comes into view after newer ones are read. The
page learns where it started from `/api/bootstrap`: `attention.after` is the
newest delivery naming the reader that waited then (the `capabilities` view's
`attention.after`, one read through the pending index), so a delivery that
arrives after the page opened is announced even when the page's first
`attention` read failed.
Clicking a notification opens the topic, or, for a topic the reader has lost,
the outcomes page. Neither the title, the counts nor a notification marks
anything read.

## Snoozing an Ask or an Accept card

A person sends `ask.snooze` with target `{message_id}`, args `{until_ms}` and
no expected message revision. The target must be an Ask waiting on that
person or a current public deliverable awaiting that outcome owner's
acceptance (`NOT_WAITING`). For a deliverable, use the payload message ID.
For you, the dossier and Reader offer Accept, Reply… and Snooze in that
order. Release notices keep OK and cannot be snoozed. The deadline must
be an integer UTC millisecond after now and at most 365 days away (`INVALID_ARGUMENT`). Each person can have 200
active snoozes (`TOO_MANY_SNOOZES`). Replacing one resets its timer.
`ask.unsnooze` takes the same target and accepts empty args. Web sends
`{if_until_ms}` with the displayed deadline for Wake now, Undo and Retry.
Core checks that deadline when clearing the timer. A different or expired
timer returns `SNOOZE_CHANGED` without changing it. An absent timer is a
successful no-op. Waking never answers the question or reads the message.

When a person snoozes an Ask, Core also checks the other waits in its
dossier and any later unread delivery. If both are clear, Core records a
personal aside through the last visible message. Snoozing acknowledges
only the snoozed cards’ deliveries. Personal unread marks stay intact,
even on those cards. If a later unread reply prevents a new placement
when changing a timer, the dossier reopens and the Ask keeps its new
deadline. The earliest timer in a hidden dossier sets its return time.
A mention or direct reply returns it immediately. Other posts follow the
usual archive rules.

The rail's **Wake now** targets the root and sends both `if_until_ms` and
`if_aside_revision`. A stale placement returns `SNOOZE_CHANGED`. Waking a
snoozed dossier manually clears its timers together. At the deadline,
Health returns the dossier even if the original wait ended. Either wake
moves the dossier to the top. A live Ask returns to For you with its gold
badge. New reflects genuine unread messages. Waking never creates a
personal mark. A later archive, Trash or earlier return takes precedence.

While the timer runs, that reader's waiting and addressed counts omit the
Ask or deliverable. The owner can still accept a snoozed deliverable from
the dossier or Reader. Accepting, removing or replacing the payload clears
the old timer. Other addressees and agent work checks keep
their usual rules. The question still lists its waiting readers. Thread readers can see
active `question.snoozed` entries with `actor_id` and `until_ms`. The CLI
prints these in local time. An answer clears the answering reader's timer.
Resolution, withdrawal and removal clear all waiting cards for that Ask.
A scheduled dossier return can retain its deadline without a waiting card
or a Signal notice. It still counts toward the reader's limit.

For you returns `snoozed` with a count and up to 50 visible items ordered
by deadline. Each has `message_id`, `topic_id`, `workspace_id`, `asked_by`,
`line`, `topic_title` and `until_ms`. A deliverable also has `kind: "preview"`
and uses its payload title for `line`. Both plain and release-aware
windows include this list, including paged Answers. Only `release_only`
reads omit it. The earliest previews that fit the remaining response
budget are included. The count covers every visible snooze.

The topic header shows **For you** only when an active Ask in this topic
is waiting on you. While visible it includes the topic's other waits and
unread answers in the count. The rail still opens the full list, including
Checking, due comment deadlines, action results and future entries.

For you and the phone sheet put hand-written Asks first. **From schedules**
follows them, before Answers and Coming up. Its count includes waiting
scheduled Asks. Done and failed action notices follow them inside the fold
and never contribute to a wait count. Closing the fold remembers the choice
on this device and shows a short list of sources and a result count.

Both `for_you.items[].wait` and a dossier cover’s `waiting[]` can carry
`scheduled` with `kind` (action, wiki, research or missed), `source_title`,
`source_target`, `what_ran` and `changes_target`. Core identifies the Ask
by its schedule receipt after selecting readable waits. It never infers
a schedule from the question or its options. The source names the topic
and either a Wiki or a dossier and action. A completed Wiki run adds its
Ask ID and run time to the changes link. A missed run links to the Wiki.
`scheduled_count`, when present, covers the selected waits across pages.
With an answer topic, `scheduled_topic_count` counts its scheduled waits.
The usual waiting totals and choice controls still apply.

The Web window and phone sheet share a **Coming up** fold. It keeps the
reader's saved fold preference and shows the first 50 entries from the
[reader projection](dossier-covers.md#coming-up), with its full count.
Only the time shows for today. Other days start with the weekday. On a
temporary read failure, the For you timer page still offers guarded Wake now.

The link opens the Ask or deliverable, cover action or Wiki. Run now checks
the current cover and opens its confirmation for a risky action. Skip uses
the displayed occurrence. Pause uses the current schedule or Wiki revision.
The two choices on a pending confirmation answer that exact Ask. Research
Wikis can request another Tell from their keeper when the schedule stays
intact. Records Wikis offer Run now only when Core confirms they can
request another Tell without moving the next slot. Unread action results
appear as notices alongside releases. Open a success to read its reply or
a failure to see the matching run. Neither adds to the waiting count.

Pass `next_cursor` back unchanged. Plain pages normally return an integer
sequence. When wakes affect ordering they use the same arrival cursor as
the window, `[-arrival_ms, 0, -sequence]`. This position remains valid if
the reader answers the last displayed Ask before loading the next page.
Existing integer cursors remain accepted.

Counts return at the deadline. Health processes up to eight due timers at
a time, checks that each Ask or deliverable still waits, and queues a fresh
Signal notice for configured readers. The woken card uses its wake time for
arrival order and carries `wait.snooze` with `until_ms` and `woke_ms` until answered or
snoozed again. The waiting reader also sees these times on that Ask as
`question.snooze`, even when For you shows another Ask from the same dossier.
The original message keeps its send time.
