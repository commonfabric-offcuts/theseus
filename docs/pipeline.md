# The pipeline

An outcome may keep a pipeline: every piece of work it delivers, numbered,
from the message it grew out of to the release that shipped it. It is a record
in Theseus (schema version 29), not a page anyone keeps by hand. The tables
and commands are `aim_next/pipeline.py`; the rules it shares with the outcome
light (the glyph, stage names by round, typical times) are
`aim_next/outcome_rules.py`; the page is `web/pipeline.mjs`, with its words in
`web/pipeline-words.mjs`.

## What it holds

- **The pipeline** (`pipelines`): on or off, its title, its unit ("item",
  "items"), whether items are sized small, medium or large, whether it ships in
  numbered releases, and the words for its four sections.
- **Stages** (`pipeline_stages`): the outcome's own, in order, each with what
  done means, what gates it (checks by name, the owner's word, or words), its
  rounds (`none`, `together`, or `split`: the first round apart) and whether a
  piece or a whole release passes through it. A change applies to items that
  enter a stage after it; past times stay with the stage they were measured in.
- **Items** (`pipeline_items`): a number that never changes, a title, words, a
  size (optional, even in a sized pipeline: an item can be added by its title
  alone and sized later), who raised it, its section (`now`, `next`, `later`, `candidates`,
  `dropped`) and place, its candidate group, the items it waits for, and, when
  it is still gathering context, the reply thread or Notebook page that holds it.
- **Where an item came from** (`pipeline_item_sources`): messages, Notebook
  pages or notes. A message is shown only to someone who can open that message,
  each message asked on its own (someone a message named can open it after leaving
  its topic, and no other message there); others see "a message you can't open".
- **Pieces** (`pipeline_pieces`, `pipeline_piece_members`): the work on one or
  more items in one topic, and a release's piece combined from approved ones.
  Each stage a piece enters is a row in `pipeline_stage_entries`, with when it
  entered and left, who left it and how (approved, sent back, passed, held,
  done, combined, dropped).
- **Events** (`pipeline_events`): every change, with who made it and the place
  before and after. Undo is a new event naming the one it undoes.
- **Message subjects** (`message_subjects`): `message.post` may name the items
  a message is about (`subjects: [{kind: "item", ref: 92}]`). An open ask about
  an item is what makes it "Waiting on you"; nothing else does.
- **Release notes** (`release_notes`): the smaller changes a release shipped
  with no number of their own.

Shipped is read from the release records (`releases`, written by
`record-release`): an item a recorded release names has shipped in it.

## Read a window of events

The `pipeline_events` view takes `workspace_id` and either a `window`
(`{from_ms, until_ms}`, inclusive start and exclusive end) or the `cursor`
from a previous answer. Supply UTC millisecond bounds for the local day you
want to see. A window can span up to 48 hours. The view also accepts the
normal `limit` and returns `items`, `cursor`, and `has_more`. Use the
returned cursor to finish paging or to check for newly recorded events in
the same window. Start a fresh window to read a different day.
The event page and the `pipeline` sections return
`relevant_versions.pipeline` and `relevant_versions.pipeline_facts` from
their read transactions. The fact version is the sequence of the outcome's
latest pipeline fact, including release records, or zero before the first
fact. The work canvas aligns the trays after it consumes the events and
both versions match across reads.

Events have a stable `id`, a time `ms`, a `kind`, and item numbers in
`items`. The kinds are `filed`, `moved` for Later to Next, `build`,
`review`, `wait`, and `release`. Build, Review and Wait name their
piece, topic and round. Review uses the time the round ended and reports
the outcome as `held` (including sent back) or `approved`. Release uses
the time Core recorded it and includes `release` and `deployed_ms`.

With `include_move_approvals: true`, the window also includes every move
cleared by a move-Ask approver, whatever its destination. Each names
`because_author_id`, `because_grant_seq`, the move event and its destination.
The cursor keeps the choice. The default window keeps the canvas semantics.

With `include_lanes: true`, stage events also carry the lane bound when that
entry or Review decision was recorded, when known. An initial lane bound in
the piece-start command counts from the first entry. A hand-off counts from
the next recorded entry or decision. Older hand-offs carry event credit
when the retained receipts can identify their order in a bounded read.
The `open_lanes.items` page gives `piece_id`, `stage_id` and `actor_id`
for each open item piece. An unassigned lane has a null `actor_id`.
Pass `open_lanes.after` as `lane_after` to continue the snapshot independently
of the event cursor. The reader only combines
lane pages from the same `commit_seq`. The run uses the current assignment
for the live Build trays and the recorded lane when replaying a stage.

Core verifies outcome access on each read. Cursors are scoped to the
reader, outcome and authority. Item, stage and release records each
keep their existing sequence. Core merges the next records in timestamp
order, with source order breaking ties. A backdated record keeps its
position in its own source. A cursor advances only the
sources whose events it returned. Review decisions use the sequence of
the next stage entry, recorded in the same act as the decision, so a
decision can arrive after the cursor has passed the start of its round.
When a member drops in the same millisecond as a stage transition, the
view compares the existing operation receipts' pipeline revisions to
determine whether the member was present at the transition.
The default view projects pipeline facts. It leaves out source passages,
private links, and stage notes. A release appears when it names an item
in this outcome with release shipping enabled. It includes only that
outcome's item numbers in the release record's order.

For writing as well, start the window with `include_writing: true`. The
cursor keeps that choice. A `message` event names the recorded `by`,
`addressees`, `message_id`, `topic_id` and any item subjects in this
outcome. Only the people who can read a whisper see its event. A
`dossier` event names the canonical `root_id` and the first public reply
among its current members, including replies to joined roots. It uses
the reply's send time. The reply and dossier can span two pages. A
`page` event names the Notebook `item_id`, its creator and its
`owner_scope`. Page records have no recorded time. They use `ms: null`
and follow the timed events in Notebook creation order. They resume from
their own position, independently of the time window. No message or
Notebook words or attachments are included.

For command activity, start the window with `include_commands: true`.
It can be used with or without writing. A command event exposes the
recorded `command_kind`, actor `by`, and Core's operation time `ms`.
The selected outcome scopes the actors to its owner and current team.
The event carries no command arguments, content, receipts, or operation
keys. An unsupported command kind is reported as `unknown`. Reads do
not write a command record. Historic operations with no recorded time
stay out of the stream. Retrying the same operation keeps its original
time. Commands page in journal insertion order. A command recorded after
a backward clock change can arrive with an earlier `ms` than a command
the cursor already returned.

Schema 80 indexes the command journal by `(actor_id, recorded_ms)` for
an actor's **Last recorded act**. The time includes business refusals
that Core records. Older records can still have a null time. The existing
time-only index still serves command activity across actors.

Rolling back from 80 to 79 drops the new index and preserves all command
rows and timestamps, including acts recorded on 80. This step introduces
no row that can make that rollback refuse. Rolling back past version 78
still refuses once a command row has a recorded time.

The optional `include_tool_usage: true` adds `tool_turns` to the
response. Each row gives the latest visible finished hosted turn's
`id`, seat `by`, finish time `ms`, and recorded `kinds` counts. The
snapshot considers starts with recorded topic provenance in the selected
outcome, for its owner and current team. Tally visibility requires each
hand to have topic provenance there and a delivery range clear of
inaccessible or unattributed input. A more recent inaccessible turn leaves
the visible tally in place. The delivery ranges can include previously
settled deliveries, so Core skips a candidate when its scope remains uncertain.
The response includes no thread IDs or individual command details.

The Work through Theseus canvas also reads `role_stations` with
`workspace_id`. The view lists eligible team holders once with their actor
IDs and hosted-route flags. Each role lists its indices into that
roster. The canvas uses Intake for both the Triage and Filing steps and
Preview for both the Design and Preview steps. This read updates
independently of the event cursor. Live shows
two holders and an overflow count in the canvas and names every holder
in the readable summary. Replay keeps the actors recorded in the work.

The snapshot is independent of the event cursor and time window. For
an opt-in read, Core scans recorded hosted turns once and orders the
candidate starts by seat and recorded turn order. Wall-clock corrections
can change the displayed finish time without changing this order. For each
seat Core checks the indexed hands and delivery ranges until it finds a
visible tally or runs out of candidates. The read adds no writes.

Each source returns at most one page plus a lookahead. The existing
outcome and stage indexes scope the queries. Filtering and sorting a
window can still visit the selected outcome's older rows because those
indexes do not lead with the event timestamp. Resolving the first
public reply walks the members of each dossier encountered on the page
once. A tied drop can also visit older receipts by the actors who entered the stage or moved the
item. A fresh command window uses the time index to find its first candidate
row. The reader then seeks by journal row number, applying the time window
and team filter until it finds one page plus a lookahead or reaches the end.
Core adds the time to the existing operation insert.

## Viewing sections

The Web pipeline opens on Now and remembers the last tab on this device for
each instance and outcome. Counts follow the item rows in each section,
including every Candidates group. All shows the whole board. Waiting on you,
release information, Stages, Times, Shipped, and Dropped remain available on
every tab. Arrows and Home or End move focus between tabs. Enter or Space
selects the focused section.

Moving an item updates the counts and keeps the current section selected.
An item link still opens its record. Returning from the record reveals and
focuses the item on the board, selecting its section if the current tab hides it.
A matching board fragment also reveals its item. Choosing a tab clears that
fragment so the new choice survives reload. Native Find can reveal hidden
sections in browsers that support `beforematch`.

## Adding an item

Each section of the page (Now, Next, Later, Candidates) opens with one line,
"Add an item…": a title and Return adds the item there, last in the section.
Words (a sentence or two) and the size (three chips, S, M and L) are optional
and set on the item afterwards, in place, through `item_edit`; tapping the
chosen size again clears it.

When the outcome’s pipeline is on, right-click a starred dossier in the left
outline and choose Add to pipeline. The Reader opens with a title suggested
from the opening message. Review or edit the title before pressing Return or
Escape. Either key adds the item to Candidates, links the opening message
as its source and credits its author with raising the item. To cancel, close
the Reader with the × button.

You can use your own whisper this way. The title you submit is visible to
the outcome, so check it before sharing. An agent’s whisper cannot start an
item.

## Now's order

Now lists its pieces nearest to live first: a piece waiting in the last stage a
piece goes through (Waits to combine, approved and waiting for a release), then
each earlier stage in turn (Review, then Build), and a piece in a stage no longer
in the list after every current one. Within a stage, the piece that started
first comes first, by when it entered its first stage, whatever stage it entered
since: a piece sent back to Build keeps its place among the pieces in Build. Two
pieces started in the same millisecond keep the order they were made in. The
release being put together is listed apart, above Now ([the release](#the-release)).

The `pipeline` view sorts the pieces once (`outcome_rules.now_order`), and every
reader of Now takes that order: the page's piece cards, the right rail's Now
group where the reader has not placed its topics (docs/rails.md), the head's
Being built line, and the CLI's `pipeline` listing, which prints Now as the page
draws it: the release's items, each piece's items in the view's order (a piece's
own in the order it holds them, as its card names them), then the items in Now
not in a piece. Those keep their placed order after the pieces, as
Next, Later and Candidates keep theirs; the order of Now's pieces is read, never
stored, so an older store reads the same way.

### Current lane occupancy

On every Now page, each entry in `pieces` and the corresponding
`items[].piece` summary show the same two fields. `lane` is the actor ID
most recently bound on the piece clock, or null when unbound.
`occupies_lane` is true only for the piece that would make `--take-next`
refuse that lane as busy in this outcome. The release has no lane.

The newest eligible open Build entry wins, even when a different piece
appears first on the page. A question that waits only on the builder
keeps the lane occupied. A wait on someone else, an unmet prerequisite,
a freeze handoff for this entry and lane, or a closed or archived topic
lets another piece use it. Review retains the assignment and frees the
lane. These fields describe the current read, independent of past refusals.

## Who changes what

Anyone on the outcome (its owner or a member) adds an item, adds a source to
one, and changes an item's title, words, size, group, what it waits for and
where it gathers; only the owner and the coordinator change who raised it. The
owner and the coordinator steer together: they move, drop and restore items,
change the stages, and turn the pipeline on or off. Its title, units, sizing,
releases and section words (the rest of `configure`) are the owner's alone.
The coordinator can move the first item in Next directly into Now on the
owner's placement. The owner can move any item. The coordinator needs the
owner's go-ahead for other moves of an item the owner placed
([`OWNER_PLACED`](#the-owners-go-ahead)). An item being built
stays in Now until it is dropped, its piece is done, or its piece is set aside,
and dropping it needs a confirmation (`ITEM_UNDERWAY`), whether by a move or by an
Undo: on the page, each item on a piece card has its own ⋯ with Open its record,
Set aside to Later… and Drop…, and Drop… asks first (each with its glyph before its words, as every
menu item has, docs/links.md "A message's menu"). Only the owner gives a stage their word, takes
it off, or removes a stage that waits on it (`FORBIDDEN`); a retired stage keeps
the word it had.

Delegation can file, edit, source and move items, start and move pieces,
enter and note stages, finish pieces, and combine them. The event's `by` and
entry's `entered_by` are the person credited. Delegated events and new
entries also record the agent's `writer_id`. A later edit of an entry keeps
its original writer and records the edit in the operation journal.
Pipeline settings and freeze attestations retain their direct-actor paths.

### Setting a piece aside

Work that misses lands, or goes to Later while its spec or tests are rethought.
Moving an item being built to Next, Later or Candidates with a short `note`
(why, in a line; at most 2048 bytes) sets its piece aside, in a pipeline that
ships in releases or not:

- The piece closes: its open stage entry is left, by whoever moved the item,
  `dropped` with the words "Set aside: " and the note, which every view reads as
  `left_outcome: "set aside"`. Its stages so far stay with it, and a stage left
  this way is not a time the stage took.
- Every item of the piece moves to that section, since an item is never half in
  a piece: the one moved first (where `above` or `below` put it, else last),
  each other below the one before. Each gets its own `moved` event, whose
  `set_aside` says the piece, the note, the stages it reached and the items set
  aside together. The pipeline page's row says it ("Set aside to Later with 184
  by you, 7:12 AM, after Build › Review: why") for as long as the item stays
  there, and the item's record lists the piece with its stages and the event.
- Each item's drop is a fact with the note (`{number, aside}`), so the derived
  state treats a set-aside as a drop of each item: a release record that names
  one of them later ships it as it would a dropped item.
- An item set aside starts a new piece like any other, once it is back in Now.
- Undo of the move brings that one item back, last in Now, not being built: the
  piece stays closed and set aside (`set_aside_stays` names it on the Undo's
  event and in its answer: "Put back by you. Its piece stays set aside: a new
  piece builds it."). The other items stay where the set-aside put them, each
  with its own Undo. An Undo never sets a piece aside (`ITEM_IN_PIECE`, "an Undo
  never sets its piece aside").

Who may, and what is refused, is one rule the move and the piece's view share
(`you_set_aside` on each piece, which the page reads to offer Set aside to
Later…, so it never offers what the server refuses): the owner and the
coordinator (`FORBIDDEN` otherwise); never the release being put together
(`ITEM_IN_PIECE`: "1 is in release 23, being put together, so it stays in Now
until it ships, goes back to building or is dropped"); and the coordinator
neither while the piece waits on the owner's word (`STAGE_GATED`) nor when the
owner placed any of its items (`OWNER_PLACED`), unless the move is made on the
owner's go-ahead naming each item the owner placed
([the owner's go-ahead](#the-owners-go-ahead)). A go-ahead is not the owner's
word on a gated stage, so it never lifts `STAGE_GATED`. The page offers Set
aside to Later… only where no go-ahead is needed; with one, the coordinator
sets the piece aside with `move --to later --note "why" --because MSG`.
Without a note it is refused
(`NOTE_REQUIRED`: "4 is being built now, so moving it to Later sets its piece
aside, with 3: say why in a short note"), and a note on any other move is
refused (`INVALID_ARGUMENT`). On the page, Set aside to Later… opens one line
under the item, "Why set it aside?": Return or Escape sets the piece aside;
an empty Escape closes without moving it.

A stage gated on the owner's word is entered only with an ask to the owner,
written by whoever enters it, in the piece's topic (`ASK_REQUIRED`), and left
only by the owner (`STAGE_GATED`), however it is left: to the next stage, as
done, dropped with its last item, or combined into a release. The database
keeps this rule where every stage entry is opened and closed, not each command,
so no way of moving a piece steps around it.

A stage gated on checks is left only when each one's newest reading passed: for a
release piece, a reading at its commit (`STAGE_GATED` otherwise). The deploy
writes those readings for the candidate before it moves the release piece from
`checks` into `deploy` ([targets.md](targets.md#what-got-worse)).

### The release

An outcome whose pipeline ships in releases has at most one release at a time:
its open release piece. A release piece is open until an event ends it, and is
never read as ended from other records. Everything that means "the release" asks
that one rule (`_the_release`): `combine`, taking items back from a held release,
the piece an item is in, which candidate run is the release's, the head's Next
release, the deploy's read (`checks --live`) and its move into `deploy`, the
release check's `--report`, and which piece a candidate's readings name.

- Its number is not stored: it is the last release a record names, plus one, so a
  number is spent only when a deploy records it.
- `combine` makes a release only while there is none (`RELEASE_OPEN` names the
  one being put together); approved pieces wait in their last stage. Its
  optional `release_number` must be that number (`RELEASE_NUMBER`). Its topic
  may hold a piece still under way: the `pipeline` view lists the release
  apart from Now's pieces, and the right rail draws one row of Now for a
  topic, however many pieces it holds (docs/rails.md).
- While it is open, the pipeline stays on and keeps shipping in releases:
  `configure` refuses turning either off (`RELEASE_OPEN`), so the settings never
  change what is in it.
- It ends when no item is left in it, or when the record of its release is
  written. Emptied, it is left `dropped` when every item was dropped, else
  `held`, saying what took its items: "Every item went back to building", "Its
  last items shipped in release N" (older releases), or each of them ("Its
  items went back to building or were dropped"); its topic is as it was. Its
  record is a release record whose number is the next one, since that is the
  number the release ships as.
  Any deploy that records the next release ships it, from whatever stage it is
  in, a stage that waits on the owner's word among them (the end is the
  record's, nobody's): the release being put together, even a hotfix of
  another commit naming none of its items. `record-release` then leaves its
  entry `shipped` ("Shipped in release N") in the transaction that writes the record; an item it holds that
  no record names has not shipped and goes back to building (`returned`). A
  record written again ends nothing. A piece that ended never held a number, so
  the work combined next is that same release.
- What a record names has shipped wherever it is still being built: it leaves
  every piece still under way. A record of any other number, such as an older
  release recorded late (a backfill, or a deploy writing a record the instance
  lacked), ships no release, so an item it names that is in the release leaves
  the release, and nothing else changes. A release it leaves with no item has
  ended as an emptied release ends, never as shipped, and the work combined
  next is that same release. An item a record names in a piece of work still
  being built (a trailer naming it on another release's commit) leaves that
  piece the same way, and the piece builds the rest, so combining it never puts
  a shipped item in a release. Turning releases on makes the records already
  written the outcome's, so what they name leaves its pieces under way the same
  way.
- What shipped is never built again: `piece_start` refuses an item a release
  record names (`ITEM_SHIPPED`), whichever record named it, and what shipped in a
  release stays in that release. Dropping an item leaves only a piece under way
  (D25), and a shipped item is never dropped (`ITEM_SHIPPED`).
- A record overtakes the acts it makes impossible. The deploy takes a record's
  items from its commits, so a record can name an item someone already dropped,
  or took back from a held release to build again: that item shipped, and both
  acts would have been refused after the record. An item's pieces, in the order
  they took it, are one line of work (combined into a release, gone back to
  building) until it is dropped or ships; a piece that takes it after a drop
  starts new work, and a drop leaves its mark where the item was, in a piece or
  last left one (dropped while no piece holds it, after its release shipped
  without it). **A record naming an item ships it in that release**: the item is
  listed under that release, and the record counts as if it had come before the
  acts it makes impossible. A drop of the item that no piece took it after, its
  last, counts for nothing, and so does the combine that drop kept it out of:
  the item went on with the piece it was dropped from, into the release that
  piece was combined into. For the release the record ships, so does a return to
  building: the release takes the item back, and whatever was building it again
  has shipped it. A piece that finished keeps its items, and a record names no
  item another record shipped, so what shipped in a release stays there.
- **What a release ships.** The record of the next release ships one release
  piece: the one open, the release being deployed, or with none open the release
  emptied while it was the next one, if it would hold an item the record names
  had the record come first (a record naming none of its items finds it emptied,
  as it is). That release holds each item its record names that it holds, or
  would hold but for the acts the record overtakes; an item it held that the
  record does not name has not shipped and goes back to building (`returned`).
  So a release's contents are what its record names that came to it through its
  pieces, and every item a record names, wherever it was, is listed under that
  record's release. A release combined after the record was not open when it
  was written, so a record made while none was open (a hotfix, a deploy's
  record of the commit already live) ships none, and the release combined next
  is the number after it.
- **The derived state.** What each piece holds, how each piece ended and which
  topics the pipeline holds shipped are derived, not decided by whichever command
  ran last. The facts are each outcome's log, in the order things happened
  (`pipeline_facts`, which keeps its past): every `piece_start` (a return to
  building among them), `combine`, drop (by a move or an Undo, or one per item
  when a piece is set aside), `piece_finish`,
  release record, and turning releases on or off; with each piece's kind and
  topic and the items each record names. One pure function of the facts alone
  (`pipeline_state.derive`) plays the log in order and applies the rules here
  when it reaches each record, so facts that commute (a backfill, a drop, a move,
  a combine, a start) give one state in every order. Two families of orders
  differ by design, because in them the later act is not one the record
  overtakes: a drop that empties the open release before the next release's
  record names none of its items leaves that release emptied, where the record
  written first ships it; and a return to building is taken only while the
  release is held, so where the record comes first the return is refused and an
  item the record does not name has gone back to building with no piece holding
  it. Every
  pipeline write appends its fact and then writes only what differs between
  that state and what is stored (`_settle`), in the same transaction.
- **The end of a piece.** A piece of work still under way ends once it holds no
  item: it has shipped if any of its work shipped (an item it held, or combined
  from it into a release, that a record named before a drop ended its part),
  "Shipped in release N" with N the newest such record, and was dropped
  otherwise. A release ends shipped by its record (above), and otherwise once it
  holds no item: `dropped` when every item was dropped, else `held`, saying what
  took its items ("Every item went back to building", "Its last items shipped in
  release N", or each of them: "Its items went back to building or were
  dropped"). When it ended, and whose act it was (nobody's for a record, and for
  the records turning releases on takes), stay as first written; an end that is
  nobody's leaves even a stage that waits on the owner's word, and the database
  allows that only at a record, or at turning releases on, in the outcome's
  facts; a later record can change only how it ended, to `shipped` or
  to what took a release's items, and the database allows that rewrite and no
  other on a left stage entry. A combine (`combined`) and a finish (`done`) end
  a piece by their own act.
- **A topic the pipeline holds shipped.** The pipeline holds an ordinary topic
  (never the outcome's conversation) shipped (D1) while none of its pieces has
  work left (an item still in one, or combined from one and still being built,
  that no record names and no drop ended), no release in it is being put
  together, and some of its work shipped, N the newest release that shipped
  any. For an agent-created Build topic in an enabled pipeline, the actual
  record makes it **Done** for every reader (1081), with "Live in release N
  since 9:05 AM Tue Nov 10" using the deploy's own time zone
  ([times.md](times.md)). A legacy person-linked topic keeps **Ready for review**
  and the person's Done action. Conversations never close this way.

  Core writes its state, by nobody, in the transaction changing the hold
  (`_settle`). An earlier manual Done is retained. Otherwise starting the hold
  replaces the prior state; a newer release updates Core's own state/note.
  A later explicit manual word stands until the hold changes. A message,
  including the shipping announcement, preserves Core's Build Done; an
  ordinary/manual Done still reopens on a new message. New actual piece work
  unarchives its topic and reopens a completed one. Partial shipment or a
  combine still awaiting a record leaves ongoing work open.

  A bound agent topic wholly set aside into Candidates or Later, with no open
  stage entry, is archived by that item's placement transition. Starting work
  opens it again; moving an item back to Now alone is not starting a piece.
  Archiving keeps its state, notes, asks and all set-aside history. It neither
  finishes the item nor changes who may read it. Ordinary/unbound topics are
  not classified by title or source prose. Only the topic set belonging to the
  transition is considered; unrelated parked topics are not swept. Legacy
  cleanup needs its separate exact reviewed topic list.

  The existing table retaining Core's shipment hold remains named
  `pipeline_done_topics`; no extra lifecycle authority or schema step is added.
- Upgrading to version 30 writes version 29's pipeline as facts, in time
  order; the first pipeline write after the upgrade (the deploy's record is one)
  writes the state they derive.
- The gate (D18) reads a release piece's readings at its commit: the newest
  commit checked for it, else the one `combine` was given.
- Only the release check's own run of a candidate reads for the release:
  `record-checks` names the release on the run's readings and refuses a run that
  names a piece itself, and a member's report, a trial or a base rerun names none.
- A candidate run's release is the one after the release live when it ran, so a
  candidate that never shipped keeps its number.

### The owner's go-ahead

When the owner placed the first item in Next, the coordinator can use
`move OUTCOME ITEM --to now` on that placement. The move event records the sequence
of the owner's placement in `owner_placement_event`. Other moves of an
owner-placed item still require the owner's go-ahead, including skipping
ahead in Next, choosing a relative position, or undoing a move.

To start the first eligible item on a free lane, use
`piece OUTCOME ITEM --stage build --take-next --clock FILE`.
A Build role holder may take the next item for its own lane. An agent with
no role record may also do so after a lane binding in that outcome. The
owner or coordinator may name another lane. A person steering the pipeline
supplies an existing agent-opened topic with `--topic`. Core checks that the lane has no piece in Build and
finds the first item in Next whose prerequisites can be used. In a release
pipeline, an ordinary prerequisite in Wait can supply its exact frozen head
when an independent Auditor has approved that head in the current round.
Schema prerequisites wait for recorded Live completion. A shipped bundle
can settle a slice through its recorded coverage. Prerequisites that would
supply different heads wait until one exact base is sufficient.

A refusal to take a later item names the one that can start. A refused claim
creates no topic. The move into Now, Build topic and lane binding commit
together. The move event's
`lane_advance` records the lane and each earlier item's unfinished
prerequisites. A stacked claim also records `build_base` with the exact
`head_commit` and each approved prerequisite's number, piece, freeze
revision, Wait entry and Audit receipt. The start result, piece view and
work context show that base. The view lists `needs_recheck` when a
prerequisite's recorded approval stops applying and `waiting_for_live` for
prerequisites that still need a release. The earlier items retain their
places in Next. A stacked build can complete Review. Its release waits
until the recorded prerequisites are Live and its base needs no recheck.
A prerequisite that returns to Review can clear recheck with a new Audit round
on the same freeze. Its dependent Build lane steps aside while the recorded
approval needs rechecking and can return when that exact source is approved
again. Combine records the approved Wait entry it transferred so the dependent
can recognize that source when it goes Live.
Work in Review or landing leaves the lane free to take the next item.

During an open judged window, ordinary Audit requests and Review continue.
An ordinary piece remains in Review until the window closes and its entry
to Wait is allowed.

For a release pipeline, the owner or coordinator records explicit slice links with
`item-edit OUTCOME PARENT --bundle-slices N,M` or `--track-slices N,M`. Each
child belongs to the same pipeline, and the links cannot form a cycle. An
umbrella's release satisfies needs for its bundled slices. Those slices keep
their own release history. A tracking item is a board entry for its slices
and cannot start Build. It moves into Completed tracking items once all its
slices are satisfied, including slices covered by a released bundle. A
tracking item's completion satisfies needs for it, and the item shows the
release that completed the last slice. The actual release's item list stays
the same. Existing releases also count when the links are recorded.

Recording the exact freeze also frees the bound lane while the frozen piece
waits to enter Review. Once the builder's current turn ends, the runner can
offer that hosted seat a turn if the lane is still free and Next has an
eligible item. The seat reads Next and uses the same atomic take-next command.
A free lane's offer stays open until the lane binds work. When a different
item becomes first eligible, the runner can offer that item even if the
lane already received the earlier offer. The wake names the item and its
title. The take-next command decides which lane takes it.
A piece sent back to the lane for Build takes priority over the queue.

### Design approval on a new source

A public source verdict from an independent Preview holder gives the piece's
item numbers, full reviewed head and base. The piece's Build lane history
determines which builders are excluded. Use
`Design approved: 123 at HEAD from BASE.` or `Design hold: 123 at HEAD from BASE.`
in the piece topic. A newer Hold takes precedence. An older `Approved:`
verdict without a base can use an unambiguous base already frozen for that
exact head on the piece before that verdict.

The CLI compares the exact Git changes in `web/`, `aim_next/` and
product documentation under `docs/`. Tests, internal seat instructions and
`web/startup-modules.json.gz` are outside the comparison. The bytes capture
paths, modes and full old and new object IDs. A qualifying freeze keeps
`design_approval` with the original verdict's message and revision, the
approved base and head, and the candidate base and head. The original
approval remains the source when it carries again. Freezing the same source
can attach its first Design receipt without changing the freeze revision.
When a piece already has a Design approval, a changed product diff needs a
fresh Design verdict before the source can be frozen. Audit still checks the
exact frozen head in its own Review round.

### Audit handoffs

The release pipeline gives a frozen Build entry ten minutes to receive an
Audit request. If none has been sent for that exact head and Review round,
Core asks the outcome's primary Audit holder in the piece topic. The
primary is the eligible agent with the earliest continuous Audit assignment.
Core uses the next eligible holder if the primary froze the piece or is
its Build recipient. It keeps an existing Review round or opens Review
from Build. The Ask links to the
builder's public handoff, which must name the full frozen commit. For a
guarded freeze the handoff comes from the coordinator. An absent handoff,
unavailable reviewer, or blocked Review stage leaves the piece in Build
and names the responsible actor on the day cover.

An Ask sent during Build carries into its next Review. On a same-head
retry, a request sent during the departed round belongs to that round.
To send an Ask for the next round before entering it, write the round in
the request, for example `Please Audit item 12, round 2, at FULL_SHA`.

The coordinator records the judged window alongside the Build announcement
with `aim-next audit-window OUTCOME open` and `aim-next audit-window OUTCOME closed`.
Read it by omitting the state. The first explicit record takes precedence
over the initial inference from approved judged work and active judged
releases. A recorded close pauses those exact sources. New judged work
opens the inferred window again. An open window holds the timer's
requests. Closing it makes the held freezes eligible on the next Core
runner check, within two minutes while the runner is active.

Core recognizes a public Ship or Hold on the current freeze and Review
round from any current Audit holder independent of the piece's freezer
and Build recipient. The latest posted verdict on each item takes
precedence, including a newer Hold from another holder. A matching verdict
that still needs a stage change after ten minutes names the piece's owner
on the day cover. Advancing the stage clears the wait.

The verified deploy record retains a wake for each lane that shipped a
piece. A hosted seat receives the offer when its turn has ended, its lane is
free, and an item in Next can start. The runner rechecks the lane and queue
at the start, and the ordinary take-next command assigns the item atomically.
Pending offers survive a runner restart. Each release is offered once to a
seat, and a manual Build binding takes care of the pending offer for its
lane. A history backfill does not offer a turn.

The owner can designate one current member to answer move Asks in this
outcome. `pipeline.move_approver` takes a `workspace_id` target, an optional
`pipeline_revision` fence and an `approver_id` (null clears it). An optional
`approval_message_id` cites the owner's public standing instruction in this
outcome. Core records each grant, replacement or revocation as a pipeline
configuration event. The `pipeline` view exposes the current `move_approver`
and grant event. This grants no power to steer or to act as the owner.

Another participant can send the approver a public Go ahead Ask such as
“Move item 92 to Later?” Both the Ask and the answer must come after the
owner's latest placement. Start with one move and one destination. The
question can be bold and can follow an @mention of the approver. An
explanation may follow the question. Keep other moves, questions and
alternative sections out of it. Core quotes just the opening proposal in
the approver's reply, whether a person or an agent answers. A recorded
`message.answer` binds the decision to the exact Ask revision, grant,
owner placement, outcome and destination. Only the current yes reply can
serve as `because_message_id` for that move. Editing, retracting or holding
either message, withdrawing the Ask, replacing the grant or changing the
placement prevents reuse. The approver cannot execute their own approval
or authorize moving a whole group with one answer. Ordinary steering, Undo,
stage gates and the head of Next rule still apply.

The move records `because_author_id`, `because_grant_seq`,
`because_approval_message_id` and `because_message_id`. The activity
window identifies these moves by approver and grant. The item's history
shows the citations to readers who can open them.

A move can name the message it is made on as `because_message_id` (the CLI's
`--because`): one the mover can read, and never an agent's whisper
(`WHISPER_STAYS_PRIVATE`). A person's whisper counts as their word: the owner
may whisper the go-ahead to the coordinator, and everyone else reads the move's
reason as a message they can't open. When the coordinator needs a go-ahead
for an item the owner placed last, the owner's own message follows these rules.

- it is the owner's own message,
- in a topic of this outcome the mover can read,
- written after the owner's last placement of the item,
- and it names the item (its number standing alone in the words, "#92" or
  "92" but not the 92 in 192, 9.2 or 2:30, or the item as the message's
  subject), or it replies to a message that proposed this move: one naming the
  item and the section it goes to (its name or the pipeline's word for it;
  "drop" for Dropped).

The move's event records the message and `go_ahead` (the owner it was
theirs), and the item's record says "Moved to Later by build-master on tony's word",
the word linking to the message for a reader who can open it (another reader
sees whose word it was and no link, nor the message's id). A word that is not a
go-ahead refuses the move and says why, and nothing moves:

| What is wrong | Code | Words |
| --- | --- | --- |
| none named | `OWNER_PLACED` | "tony placed this item at …. Say so once in this outcome's conversation; Theseus does not move it back. Once tony says go ahead, move it with that message as because." |
| a message the mover cannot read, or none | `FORBIDDEN` | "You can't read a message m-…, so it is not a word to move on. Nothing moved." |
| an agent's whisper | `WHISPER_STAYS_PRIVATE` | "m-… is an agent's whisper, and it stays private: it is never the word a move is made on. Nothing moved." |
| in another outcome | `OWNER_PLACED` | "tony placed this item at …, so it moves only on tony's word, and m-… is not that: it is in another outcome. Nothing moved." |
| not the owner's | `OWNER_PLACED` | "…: it is build-master's message. Nothing moved." |
| older than the placement | `OWNER_PLACED` | "…: it was written before that placement. Nothing moved." |
| not about this move | `OWNER_PLACED` | "…: it does not name 92, nor reply to a message that proposes moving 92 to Later. Nothing moved." |

The owner's own moves need no go-ahead; a move of an item the owner did not
place records its message with no `go_ahead`. Setting a piece aside moves each
of its items, so the go-ahead must name every one of them the owner placed
(or reply to a message proposing that move); when it does not, the refusal
names the item ("tony placed 4 at …, so it moves only on tony's word, and m-…
is not that: it does not name 4, …"). Each item's event then records
`go_ahead`, and its row and record say "Set aside to Later with 4 by build-master on
tony's word, …".

## Turning it on and changing its stages

Turn on is one tap, for the owner or the coordinator: the pipeline starts as
"Pipeline", with items sized (or, if it was on before, as it was). The owner then changes the title where it stands
in the page header (Return, Escape or clicking away saves it) and
whether items are sized with one chip under it.

Change stages turns each stage into its own line, edited in place: its name and
what done means save on Return, Escape or when you click away. An empty
stage name stays open with “A stage needs a name.” Rounds is three chips (no rounds, rounds together, the first round apart)
and the owner's word one chip, each saved on its tap (the coordinator sees the
owner's word on a stage but has no chip for it, and no cross on that stage); the arrows move a stage
and the cross removes it, with Undo. A new stage is one line, "Add a stage…".
Every change sends the whole ordered list through `stages_set`.

When Theseus is too busy (its answer names `SERVER_BUSY`, `DATABASE_BUSY` or
`AUTHORITY_BUSY`), the page says so in its own words, with Try again, where the
change was made: "Not saved: Theseus was busy." for a change it could not take,
which keeps every word typed (Try again sends it again, as Return would); and,
when only the read after a saved change was refused, "Saved. Theseus was busy,
so this page does not show it yet." The page stays as last read until a read
goes through; a refused read with no change of the person's before it heads the
page instead ("… may not show the latest changes", or "… could not be read
yet" before the first read). A read made after a change, or by its Try again,
that fails another way (the connection dropping a moment after Theseus answered,
as on a phone on the move) is said the same way, in the page's own words: "Saved.
This page could not be read again, so it does not show it yet.", or, after a change
not saved, "This page could not be read again, so it may not show the latest
changes.", with a Try again that reads. The read's own failure is never said under
a change, where it would read as the change's and ask for it to be made again.
Such a line is said where the change it followed was made, never where an earlier
read's line was. A read overtaken by a newer one, however it ends, says nothing:
the page is as the newer one left it. A
field whose words were saved keeps showing them until a read does. While the page does not show its last saved change, a further
change is sent only after the page reads it again (it would carry a revision
Theseus has moved past); when that read is refused as busy, the change is not
sent and says "Not saved: Theseus was busy.", and when it fails another way, "Not
saved: this page could not be read again first.", each with Try again, which reads
first again.
However a change ends unsaved (not sent, refused, too busy), what was typed for it
stays. A one-line add's line clears on Return and is the person's alone after it;
each title not added is kept on a line of its own under it, saying why beside its
words, where it can be corrected, and where Try again (or Return) adds what it says
then, once; Escape uses that same retry, while an empty title closes without
adding. Refusal keeps the words and reason. A title whose answer was lost (the connection
dropped, or Theseus could not confirm it) may have been added, so it is never said to
be unsaved: it stays as it was sent, saying "Not known whether this was saved: Theseus
did not confirm it.", and Try again (or Return) sends that same change under the same
operation, so Theseus answers with what it recorded, or adds it then: once either way.
It stays so through a busy Try again, until Theseus answers the change itself; a
refusal it records is then said as not saved, and the title can be changed and added
anew. However many titles are not added, and whatever
is typed on the line meanwhile, each stays where it was typed. Where the change before,
at the same place, is saved and not shown yet, that stays said under the line ("Saved.
Theseus was busy, so this page does not show it yet."), with the one Try again,
which reads the page before it sends. A Removed line with Undo shows
only once the removal is saved. A repaint that takes away the field being typed
in is not the person leaving it: it saves nothing (a stage's name and done-when,
and an item's words, save on Return or when the person leaves the field).

## Commands and views

Commands, each with the revision it checks:

| Command | Target | Expected |
| --- | --- | --- |
| `pipeline.configure` | `{workspace_id}` | `pipeline_revision` (0 to create) |
| `pipeline.stages_set` | `{workspace_id}` | `pipeline_revision` |
| `pipeline.item_add` | `{workspace_id}` | none |
| `pipeline.source_add` | `{workspace_id, number}` | `item_revision` |
| `pipeline.item_edit` | `{workspace_id, number}` | `item_revision` |
| `pipeline.item_move` | `{workspace_id, number}` | `item_revision` |
| `pipeline.piece_start` | `{workspace_id}` | none |
| `pipeline.landing_path_record` | `{piece_id}` | `piece_revision` |
| `pipeline.stage_enter` | `{piece_id}` | `piece_revision` (optional) |
| `pipeline.stage_note` | `{piece_id}` | `piece_revision` (optional) |
| `pipeline.combine` | `{workspace_id}` | none |
| `pipeline.piece_finish` | `{piece_id}` | `piece_revision` (optional) |

`pipeline_landing_path {piece_id}` reads a piece's current
`observation` (`piece_revision`, `freeze_revision`, `approval`, and
`release_count`) together with its last `landing_path`, or null if none
has been recorded. A piece's approval is `{seq, at_ms}` or null. The
freeze revision is null until the piece has a freeze. The release count
also advances when someone records a backfill.

To record a reading, the builder, coordinator or owner supplies
`path` (`ordinary`, `judged`, or `uncertain`), `refusal` (a reason for
`uncertain`, otherwise null), `guarded_paths`, `evidence_required` (a
list of descriptions), `blocking_waiters` (pipeline item numbers),
`base_commit`, `candidate_commit` (full Git SHAs), and the
`observation` under which the reading was made. Core refuses a write
if the observation moved. It adds the recorder and time as `by` and
`at_ms`. Recording replaces that piece's earlier reading and advances
the pipeline revision. It leaves the piece revision alone.

The pipeline includes `landing_path` with each item piece. A saved
reading has `needs_checking_again: true` if its piece revision, freeze
revision, approval, or recorded release count changed. The saved
reading is descriptive. The installed guard governs landing.

The landing path appears at the top of active item pieces in a release
pipeline and on their item records. An ordinary path shows the remaining
approval, Node comparison and landing slot. A judged path names the
guarded paths, required evidence and any blocking items. An unfrozen
piece points to its freeze. Missing and stale readings ask for another
check, and an uncertain reading keeps the guard’s reason in view. The
Next release card continues to show when the combined release is judged.

An ordinary reading can hold the Node comparison for its approved source,
carry and live base. The result records a pass or the comparison's failure,
with its time and expiry. A new source approval clears the old comparison.
After a new reading on a changed live base, the last comparison can explain
why a fresh one is due.

An ordinary item waiting to combine can offer its carry when its current
guard reading agrees with the exact Audit approval and a passing, unexpired
Node comparison on live. The landing kit records the exact command and
Theseus Tells Build once per carry and base. Review shows the offer after
that Tell. A stale reading, a changed live base or an Audit hold removes
the offer. The final preflight and merge read this state again.
When Combine transfers a current ordinary offer for one exact carry, the
combine record keeps the link to its source. A resumed landing rechecks
that source’s evidence and latest Audit verdict before merge.

One ordinary piece can carry up to eight items in piece order. Each item
needs a current independent Audit ship verdict for the same review round
and the same frozen or carried commit. A hold on any member stops the
offer. For a multi-item piece, `ordinary_merge` binds the offer message to
the verified merge and its ordered parents (live, carry). Combine transfers
the entire ordered list. Checks and publication verify that list again.
The landing folder uses the first item number. Set `items` in `SPEC.json`
to the full list and prepare one card per item. Only groups of separate
pieces use `source_piece_ids`, with one item per source.

The Now response's `facts.release_options` compares the earliest ready
ordinary fix with the next ordinary companion when the release slot is free.
It uses the open pieces already read for the board and the typical durations
of the release stages. Each option shows the items, an estimated live time
when enough observations exist, and what still needs to be checked. A
forecast of a group is descriptive until it has evidence for the combined
candidate. Showing it does not hold the ready fix.

An ordinary release plan keeps one checked group and the most recent choice
for the outcome. `pipeline.release_group_record` takes `{workspace_id}`,
the two ordered `piece_ids` and exact `sources`, the full `base_commit` and `candidate_commit`,
the `comparison_sha256` of the combined passing comparison, and
`fallback_at_ms`. The landing machine records this after checking the
exact combined candidate. The coordinator (or owner) supplies the last
`release_plan_revision` and Core captures both current ordinary offers,
their freezes, Audit message revisions, and approved stage entries. The two
sources supplied by the machine must match these snapshots exactly.
The fallback time must be in the future and within both source comparisons'
validity windows.

`pipeline.release_plan_choose` takes the same target and revision, with
`option` (`single` or `group`) and the option's `token` from
`facts.release_options`. Core refuses a changed option and keeps the
choosing actor, operation, live predecessor, exact sources, and estimated
live time. The Now response returns the recorded choice with its current
status. A changed predecessor, approval or missed fallback before merge
admission makes the saved group unavailable while leaving any current single
option available.
Both commands use the existing pipeline read model and operation retry.

The Build recipient can record the detached group command with
`pipeline.release_group_offer` on the chosen plan revision. Its folder names
both items in order. Immediately before requesting the merge, the Build
recipient records `pipeline.release_group_merge_gate` with action `admit`
and the exact offer message. Core checks the cutoff and the source evidence
in that write. The admission prevents a competing release choice until the
worker confirms the GitHub outcome. When the PR is still unmerged and the
branch remains at the predecessor, the worker can clear the admission using
the original offer message and admission time.

Combine transfers the admitted offer and both approved pieces when
`ordinary_group` gives the plan revision, offer message, and verified
merge with the chosen base and candidate as parents. An admitted merge
keeps its cutoff decision through Checks and restart. Core still revalidates
the source entries, freezes, Audit verdicts, predecessor, and exact comparison
evidence. It checks an admitted comparison's expiry against the admission
time. A fresh merge attempt still requires comparisons current at that
attempt.

A source is `{message_id}`, `{message_seq}` (a message by its number,
as people say it), `{memory_item_id}` or `{note}`; never an agent's whisper
(`WHISPER_STAYS_PRIVATE`). A person's whisper may be one, named by either of
its two people; since the whole outcome reads the pipeline, everyone else sees
it as a message they can't open, and the title says only what the person chose
to write there. When a
message source is an item of the outcome's conversation, `item_add` and
`source_add` write its pipeline take in the same act (docs/conversation.md),
and `part: true` keeps that item new. `item_move` takes `section`,
`above` or `below` (a number in the same section), `undo_of` (an event),
`underway_confirmed`, `note`, which sets a piece aside
([setting a piece aside](#setting-a-piece-aside)); its answer then has
`set_aside: {piece_id, numbers, events}`), and `because_message_id` (the
message the move is made on; [the owner's go-ahead](#the-owners-go-ahead)).

`combine` takes the pieces waiting in the last stage a piece goes through (the
approved ones; `PIECE_NOT_APPROVED` otherwise) into a new release piece in the
first release stage, with `ask_message_id` when that stage waits on the owner.
It makes the release, numbered as [the release](#the-release) says.

Views:

- `pipeline {workspace_id, section, cursor, limit}`: one section's items, in
  order, paged by an offset cursor. Section `now` also carries the head: the
  facts boxes, the banner for the live release until a stage is entered after its deploy, the release
  being put together ([the release](#the-release)), what waits on the reader, the pieces in Now
  ([nearest to live first](#nows-order)) and the table of typical stage times. Section `shipped` gives groups, newest first.
  Each piece in Now, and the release being put together, carries `held`: the
  asks that hold it until they are answered, newest first, `[{message_id,
  topic_id, by, since_ms, waiting_on, line}]`
  ([attention.md](attention.md#an-ask-that-holds-work)). Its row on the page
  then says "Held: waiting on you — Please restart fseventsd." above its
  stages, the reader named "you" and anyone else by name, the ask's first
  line linking to the ask in its topic; once everyone asked has answered, the
  line goes in the same commit, and while the ask's topic is archived it is
  not shown either. A piece no ask holds carries `held: []` and its row is as
  before.
  An optional `shipment_ranges` list of ordered, disjoint inclusive item-number
  pairs returns `matched_shipments`. These are the requested numbers that
  appear in release records, independent of which section or page is shown.
  The chart writer uses the same Next read to check saved times for items
  whose shipment is older than the chart history.
  On the first Next page, `waiting_now_limit` also returns up to that many
  unshipped items in open pieces with readable Ask waits as `waiting_now`. A waiting
  item names its recipients in `waiting_for` and pairs each recipient with
  their Ask in `waiting_asks`.
- `pipeline_similar {workspace_id, text}` returns `{instance_id, workspace_id,
  items}` for a reader of the enabled pipeline. Each match gives `number`,
  `title`, `section` (including `shipped`) and a whole-number `score` out of
  100. Up to five close matches appear in descending order. Exact titles
  come first. The search uses up to 24 distinct meaningful words from up
  to 16,384 UTF-8 bytes of text. Only the outcome’s indexed item titles and
  descriptions supply word frequencies. Rare words carry more weight, and a
  longer query can match all the words of a shorter title. No searchable
  words yield an empty list.
  Open items and items completed in the last 30 days qualify. Dropped items
  and undated historical completions do not. Source messages and notes are
  neither searched nor returned.
- `pipeline_item {workspace_id, number}`: one item with every source, piece and
  event. Each release piece includes `source_piece_ids` from its own combine
  fact. Each completed Build entry on a source piece includes
  `build_freeze_ms`, the earliest recorded freeze strictly inside the round.
  A freeze at a stage boundary does not establish which stage it belongs to.
  Other stages and the compact
  pipeline listing do not carry this field.
- `pipeline_row {workspace_id}`: the rail's row (title, how many asks wait on
  the reader, the newest work seen in a Now piece's topic), `you_own`, and
  `you_steer` (the owner or the coordinator, who may turn it on). The
  `pipeline` view says `you_steer` too, also while there is no pipeline yet.
  The pipeline page's rail is a topic page's: the conversation, the Pipeline
  row, the topics and the Notebook pages.

## Daily report

`aim-next pipeline-report OUTCOME --day YYYY-MM-DD [--window HH:MM-HH:MM]`
reads the selected outcome's board records. Without a window, the report runs
between consecutive midnights. Window bounds use `America/Los_Angeles` wall
time, including the start and excluding the end. An end of `24:00` means
the next midnight. An ambiguous time uses its first occurrence. A time
skipped by the spring clock change is refused. JSON timestamps are epoch
milliseconds and durations are elapsed milliseconds.

- Shipments use the deployment time recorded in the release table, including
  backfilled records. Wait arrivals count entries into Wait in the window.
  First Wait arrivals list each item whose earliest Wait entry anywhere in
  its history falls in the window.
- The release pipeline reports load-adjusted `speed-window-card` drift as of
  the window's end, using the newest candidate release-check run finished
  by deployment for each deployed commit. It needs all seven timings on
  each of the latest four landings and on at least eight of the preceding
  twenty and a positive median for each baseline companion. Each companion
  timing is divided by its baseline median. The
  average of those six ratios scales the baseline median for
  `speed-window-card` to predict that release's time. The report compares
  the average observed-minus-predicted time across the recent and baseline
  releases, with both ranges, sample counts, and the standard error of the
  difference for those residuals. A rise of 10 ms or more prints a warning
  and sets `speed_window_card_drift.status` to `warning` in JSON. The
  diagnostic is informational and leaves the landing checks unchanged.
- Pieces started in Build use the immutable start facts. Each start lists the release
  live at that time and the release containing each recorded prerequisite,
  when known. The first prerequisite edit after the start supplies its prior
  list. If an edit and a start share a timestamp, the prerequisite list is
  unknown (`null` in JSON). The report compares the start with the last
  prerequisite release. A negative interval means Build started early.
- Stage medians and worst times use entries closed within the window. Each
  entry contributes its full elapsed time, including time before the window.
  Stage totals split that same elapsed time inside and outside recorded
  audit windows, using the overlap with each explicit open and close.
  A legacy receipt without an outcome ID is attributed through the recorded
  release-pipeline settings and its matching transition.
- Build-to-Live cycle time covers items whose first Build and shipment both
  fall in the window. Stage shares use the sum of recorded time in each
  stage, clipped at shipment, divided by total cycle time across those items.
  Any interval without a recorded stage is shown separately.
- Forecasts are scored on the day of their recorded first push or Live
  receipt. The report compares the original deadline and the last revision
  recorded before that milestone with the actual time. A forecast with the
  same timestamp counts if the clock records it before an immediate push.
  Positive errors are late.

The `pipeline_report` view takes `workspace_id`, `day`, and an optional
`window`. The report uses
outcome membership and performs no writes. An empty day has zero counts
and zero median and worst times.

## The import

`tools/pipeline/export_seed.py` reads the hand-written Release pipeline page
(as `view source` returns it), `tools/pipeline/items.json` and a file of
gathered sources, and writes one seed. `bin/aim-next-admin pipeline-import
--profile P --seed S --as build-master` writes it in one transaction: the pipeline,
its stages, every item with its number, sources and progress, and the release
notes. It refuses when the outcome already has a pipeline, when the page has
moved on since the seed was built, when a source cannot be found, or when the
seed disagrees with a release record, or when a source is an agent's whisper or a
person's whisper the importing actor is not in. A question or a 🔨 on the page is not
carried: a question comes only from an open ask, a stage only from a tool.

## Not yet

- Release records name bare item numbers, not an outcome's. When another outcome
  takes over shipping in releases, its items numbered like ones a release
  already shipped read as shipped and cannot be built (`ITEM_SHIPPED`).
