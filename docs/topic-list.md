# An outcome's topics

Every topic row includes the reader’s current `reader_manages` boolean,
including folder pages, Build rows and incremental updates. It has the same
meaning as on the [open topic](topic-settings.md#rename-at-the-title-item-656).

On both `workspace_topics` pages and projected `changes` rows,
[`coming_up`](dossier-covers.md#coming-up) lists up to three entries
in the next 24 hours. The list is empty when nothing is due.

Open topics keep their creation positions, newest first. A new message or
a state change within that list updates the row in place (item 641).
Done lists the most recently completed topics first. Archived is a separate
list that keeps creation order within each of its two groups.
The web app's topic list (in the sidebar and on the outcome page) and the CLI's
`topics` verb both show the server's order.

## Folder storage

Schema 100 adds an outcome's folder tree and its topic placements. A root
folder has a null parent. A child references a folder in the same outcome.
In `folder_entries`, `alias=0` is a topic's home and `alias=1` is an alias.
Each topic can have one home and aliases in other folders in the same
outcome. Topic placement commands validate that the outcome matches.

Upgrading creates empty tables and indexes, with no backfill or new topic
reads. Stepping back to 99 drops the empty tables and refuses if either
holds records.

## Folder commands

The outcome's owner and members, including agents, can manage its shared
folders. The outcome must allow writes. Commands use the normal operation
receipt and commit any change signals in the same transaction. Tree changes
emit a workspace-scoped `folder` change naming a folder and its revision.
A folder move emits one change for each folder it moves or shifts.
Placement batches emit one such change for the outcome's `placements` record.
The outline and the outcome home use these changes to update the views they
already hold. Topic opening adds no folder selection reads.

The outcome home shows topics at the root when the folder tree is complete.
If the tree is truncated, it falls back to the flat list. Command-click
(Control-click on other platforms) toggles a topic, Shift-click selects a
range and Escape clears it. On a phone, hold a topic to start selecting and
tap to add or remove topics. The shared bar moves selected topics, aliases
them in a folder or makes a folder for them. Undo uses the original placement
operation. The browser keeps an in-flight placement command and any live Undo
receipt for the current tab and sign-in. After navigation it checks the
original operation. On the original outcome page, Check again stays on its
topic list even when the rail drawer is closed. If Core never received the
command, that explicit action retries the same operation. The page reads the
bounded folder tree when opening a destination
picker, and Core resolves the change against the selected topics' current
placements. If aliases were truncated, the card says “Also in more folders
than shown” in its hover title and accessible name. Rows without placement
fields stay readable in the flat fallback and are excluded from selection.

Agents can use the [folder CLI verbs](agent-cli.md#everyday-verbs) for outcomes
they belong to. The verbs take outcome, folder and topic IDs, and support
`--operation ID` and `--json` for the regular outbox and Core receipt. Rename
and delete take the last known folder revision with `--expected`.

| Command | Target | Arguments | Expected |
| --- | --- | --- | --- |
| `folder.create` | `{workspace_id}` | `{name, parent_id?, topic_ids?, folder_ids?}` | No folder revision |
| `folder.rename` | `{workspace_id, folder_id}` | `{name}` | `folder_revision` |
| `folder.delete` | `{workspace_id, folder_id}` | `{archive_topics?}` | `folder_revision` |
| `folder.edit_undo` | `{workspace_id, operation_id}` | `{}` | No folder revision |
| `folder.move` | `{workspace_id, folder_id}` | `{parent_id, before_id?}` | `folder_revision` |
| `folder.move_undo` | `{workspace_id, operation_id}` | `{}` | No folder revision |
| `folder.place` | `{workspace_id}` | `{topic_ids?, folder_ids?, dest, mode, before?, after?}` | Optional `order_revision` for positioned placement and `folder_revision` for a single-folder move |
| `folder.place_undo` | `{workspace_id, operation_id}` | `{}` | No folder revision |

A name is trimmed, must be nonempty, and can take up to 4,096 UTF-8 bytes.
A new folder is appended to its siblings. An omitted or null parent creates
an outermost folder at depth one. The maximum depth is eight, and a cyclic
parent chain is refused. Optional topic and folder IDs move into the new
folder in the same transaction, subject to the placement limits below.

Creation and rename return `folder` with the stored ID, outcome, parent,
name, position, revision, creator and creation time. Creation also returns
`previous_homes`, a list of `{topic_id, folder_id}` in request order, with a
null folder for an outermost home. Creation also returns
`workspace_id`, `dest`, `changes` and `undo` in the placement receipt shape.
Rename returns `workspace_id`, `previous_name` and `undo` alongside the
updated `folder`. With `archive_topics` omitted or false, Delete (Ungroup) returns `workspace_id`, `folder_id`, `folder_name`,
`parent_id`, `revision`, `topics_moved`, `children_moved` and `undo`. The folder's
child folders are appended one level up in their existing sibling order.
Its home topics move up to the parent, replacing an alias there for the same
topic. At the outermost level their home is implicit. The deleted folder's
aliases disappear. Topics and aliases in other surviving folders are kept.

With `archive_topics: true`, Core deletes the entire folder subtree and
removes its shortcuts. Each unarchived home topic the actor can manage is
archived and loses its home. Previously archived topics, Conversation and
other home topics the actor cannot archive move up to the deleted folder's
parent or to the outermost level. Outside shortcuts survive unless a home
moves into the same slot. The receipt adds `folders_deleted` (including the
selected folder), `topics_archived` and `topics_kept` (home topics moved up).
A shortcut never counts as a home. The flag must be a boolean. Core refuses
a subtree beyond the folder depth or row limits before changing anything.

Use the rename or delete receipt's `undo.operation_id` with `folder.edit_undo`
in the same outcome and as the same actor. Rename Undo restores the old name.
Delete Undo restores the folder's ID, parent and position, lifts its child
folders back into place, and restores its home topics and aliases, including
any parent alias that was replaced by a home. Topic order is kept. If an
affected folder or placement changed, the original slot has other occupants,
or the tree can no longer fit the restored folder, Core refuses the entire Undo with `REVISION_CONFLICT`.
Subtree Undo recreates the folders parent first and restores every placement.
It unarchives only topics archived by this deletion, skipping any already
unarchived. A change to any affected placement, even a move followed by a
move back, prevents the entire Undo. The tree, placements and topic state
change in one transaction. Core stores subtree Undo separately from Ungroup.
After a code rollback, a version that only supports Ungroup refuses subtree
Undo with `REVISION_CONFLICT` and leaves the saved tree intact. A new Undo
request can restore it once a version with subtree support is running again.
Undo returns the resulting `folder`, `workspace_id` and `undo_of`.
Retrying with the same request ID replays the receipt. The folder menu offers
Ungroup to move contents up one level and Delete folder to archive the tree.
The deletion notice counts archived and kept home topics across the subtree.
For a mixed selection, a single Undo restores the folders first, then the
individually archived topics. Each folder tree has its own inverse. When
two selected trees contain the same topic, even as a shortcut, restoring
one changes the placement revision. Undo names any tree it could not restore.

### Move a folder

Move an entire folder to `parent_id` (null for the outermost level). Use
`before_id` to name a child of that parent, or omit it to append. A move
that would leave the folder in its current place is refused. The parent
chain cannot pass through the moved folder, and the whole subtree must fit
within the eight-level depth limit. Topics and aliases retain their folder
IDs. The outline calculates their new ancestor counts from the new tree.

The move opens a position at the destination and shifts the folders at
and after that position. Siblings are ordered by `(position, id)`. The move
makes enough room to preserve that order when existing positions tie. Each
changed folder gets a new revision and a change row. The receipt has
`workspace_id`, the moved `folder`, and `changes`, with each folder's
`folder_id`, resulting `revision` and the `parent_id` and `position` in
its `before` and `after` snapshots.

`folder.move_undo` uses the forward receipt's `undo.operation_id` as its
target, with a new request operation ID. It restores the moved folder and
the shifted siblings to their exact prior positions. The receipt must be
from the same actor and outcome. Undo refuses the entire reversal with
`REVISION_CONFLICT` if a changed folder's revision moved, a required folder
is gone, or the original placement would now form a cycle or exceed depth.
A successful Undo returns `undo_of` and the resulting `folder` and
`changes`. Retrying a command with its original request ID replays its
receipt.

The rail uses the loaded folder tree to offer valid destinations for drag,
the Move to menu and sibling shortcuts. A move refreshes the tree and offers
Undo through the original operation receipt.

The desktop drag tag reads `folder_topic_count` with `workspace_id` and
`folder_id` when a drag starts. The view returns those IDs, the instance,
the folder revision, and the distinct `topic_count` in the subtree. It
counts homes and aliases once per topic and returns null if the subtree
exceeds 500 folders or 10,000 placements. The label can appear before
the count arrives. Opening a topic adds no count read.

### Place a selection

Supply 1 to 100 distinct topic and folder IDs in total from the outcome.
An open Build topic refuses the whole selection with `BUILD_TOPIC`. Mode
`move` changes the home or parent, with a null `dest` moving the selection
to the outermost level. A folder carries its subtree. If both a folder
and its descendant are selected, the descendant stays in that subtree.
Folders arriving at a level are appended in request order. Core refuses
a destination inside any selected folder, a result deeper than eight
levels, or a move involving more than 500 folders across the moved
subtrees. Moving a topic into an alias replaces that alias with the
home. Mode `alias` adds an alias in the
named folder, and `unalias` removes it. Both require a folder and leave the
home alone, even if it is in the named folder. Other aliases stay where they are.

For an exact position in the destination, pass either `before` or `after`
with the sibling row key (`topic:ID` or `folder:ID`). This works for moves
to a folder or the outcome root and for aliases in a folder. A positioned
drop keeps the reader's personal mixed order and changes it in the same
transaction as the placement. The destination must contain the anchor, and
its order must fit the mixed-order limits. When supplied, the
`order_revision` must match the destination's current order revision.
A rail drag of one folder sends the `folder_revision` observed at drag start.
If the folder changed before the drop, Core refuses before changing membership
or the destination order.
Done and Archived topics can still be filed or aliased. They keep any
existing rank and add no rank among the open siblings.
Omitting both keys keeps the usual placement behavior.

The result contains `workspace_id`, `dest`, `changes`, `unchanged`, and
`undo`. Each changed row contains `topic_id`, its placement `revision`, and
`before` and `after` snapshots with `home` (folder ID or null) and `alias`
(whether the destination held an alias). The lists retain request order.
An unchanged batch has no change signal and a null `undo`.

Opening a topic into a chosen folder uses the same placement write. Its
publication receipt holds this result under `placement`. Undo removes that
placement and keeps the new topic at the outcome's top level. See
[openings.md](openings.md#openingpublish).

In the rail, Command-click (Control-click on other platforms) toggles only
the clicked topic or folder. Selecting a folder leaves its disclosure alone.
Opening a topic or folder does not select it. Shift-click selects visible
folders and topics in the drawn order from the last clicked anchor.
Each topic has one selection even when several aliases are visible. Selected
folders and topics use the same highlight and full ink.

A plain click clears an existing selection. The selection bar offers Move to,
Alias in, New folder and Clear selection. Move to excludes every selected
folder and its descendants. Alias in is disabled when a folder is selected.
New folder files the selection together and opens the folder’s name for
editing. Move to and New folder each offer one Undo for the whole change for
six seconds.

Right-click a selected topic to create a folder with the selection, move the
selection, or alias it elsewhere. Command-Shift-N creates the folder directly
from the selection. Topic actions opens the regular topic menu. Remove alias
removes the clicked folder’s alias and leaves the home and other aliases in
place. The tooltip and accessible name identify topics with additional aliases.
Right-click a folder to edit its name in place, create a folder inside it, or
delete it. Undo removes the new subfolder if it is still empty. Deletion moves
the folder’s home topics and direct subfolders up to its parent.

On desktop, dragging a selected row carries all selected topics. Dragging
another row selects just that topic. Drop a topic or folder into a different
open level to insert it at the line. The tag beside the pointer names the
destination, even when its heading is offscreen. The lower three quarters
of an open folder name targets its first child slot. An outcome name targets
its first root slot for a move from inside a folder. The line is indented to
the destination level. A closed folder's center band still files the drop
inside. Hover there for 600 ms to open the folder. Hold Option to add topic
aliases at the shown slot in an open folder or inside a closed folder.
An Option drop needs at least one topic whose home is outside that folder.
While the destination order is saving in this tab, the insertion target
waits for the confirmed order. A new positioned drop then uses that revision.
Dropping between rows reorders topics for the reader when the whole
selection is in that list. When the selection spans lists, dragging any
selected row moves the group to the destination list.
Within a list, the insertion line follows the pointer through gaps and side
padding. The top half of a topic, including its starred items, targets the
position before it. The bottom half targets the position after it. The top
quarter of a folder name targets the position before the folder. The bottom
quarter of a closed folder name targets the position after it. Hold near the top or bottom of the
list to scroll. Dropping on any selected topic or its starred items leaves
the selection in place, even when it spans lists. Dropping a folder on
itself also leaves it in place.
Each saved drop offers Undo for six seconds.

Pass the returned `undo.operation_id` as the target of `folder.place_undo`
using a new request operation ID. Core reads the original placement receipt
for the same actor and outcome, including an empty folder creation. Undo
reinstates the exact home and any destination alias. When reversing
creation, it deletes the created folder even if its name changed. It
refuses the whole batch if a changed topic has been filed again, a required
folder is gone, or the created folder now holds unrelated topics or children.
Mixed placement and creation include a `folder_changes` list for moved
folders, with the same before and after snapshots as `folder.move`. The
same Undo restores those folders to their prior parents and positions. It
refuses the entire reversal when a moved folder changed or restoring the
tree would exceed its limits or introduce a cycle.
A positioned receipt also returns the destination's `order` when it
changed. The same Undo puts back that order and the placement together.
A newer destination order refuses the entire reversal.
The placement revisions also cover folder creation with topics and folder
deletion. Editing a folder name leaves this reversal available. Retrying either
command with its original request ID replays its existing receipt.

### Start a topic from a message

When an agent publishes an opening from a message in the same outcome, the
new topic takes the source topic's home at publish time. Only the home is
copied. If the source has no home in that outcome, the new topic opens at
the outermost level. The topic, home and placement change commit together.

## Activity

A topic's activity time, `activity_ms`, is the later of two facts the server
records:

- when its newest message was sent (`sent_ms`), and
- when someone last said where it stands (`state_ms`): any `topic.update` that
  gives a state, a note or who it waits on, even one that repeats the state.

Renaming a topic, archiving it or bringing it back, reading it, marking a
message, joining or leaving it, and a hosted turn in it are not activity. The
time is kept on the topic row in the same transaction that sends the message
or says the state, and it never goes back: a later act with an earlier clock
leaves it as it was. Topic reads and list items carry it.

Schema version 19 adds `activity_ms`, worked out on upgrade from each topic's
newest message and its state time (0 for a topic with neither, which sorts
last), the index the lists read, and `state_message_id` (below). Stepping back
to 18 drops the activity times, which the next upgrade works out again, and is
refused once any topic was reopened by a message, since that record would be
lost.

## A message in a done topic

A new message in a done topic brings it back among the active ones, in the
same transaction that sends the message: its state becomes `active`, said by
the message's author (`state_by`) at the message's send time (`state_ms`),
with the note "Reopened by a new message" and `state_message_id` naming the
message. A post, a prepared send and a reply all do this; a refused send
changes nothing. A message in a topic that is active, waiting or ready for
review leaves its state as it was, who said it included: a topic the pipeline
set Ready for review when its piece shipped stays the pipeline's own, so the
shipping agent's "what to try" never takes it out of review
([pipeline.md](pipeline.md)). The next `topic.update` that says where the
topic stands replaces all of it and clears `state_message_id`, even one that
keeps the state and gives no note: the note is then empty, since the reopen's
note was the message's, not said. Topic reads, list items and a committed
`topic.update`'s answer carry `state_message_id`, null for a state someone
said, and for a reader outside a person's whisper that reopened the topic
([whispers.md](whispers.md)).

## `workspace_opening`

On a cold outcome page, `{workspace_id}` requests one authorized snapshot.
Core reads both `changes` baselines before projecting any rows. It returns
`instance_id`, `workspace_id`, `workspace_changes` and `actor_changes` (ordinary
baseline responses at the same position for the workspace and authenticated
actor), `header` (the complete `workspace` response), and `topics` (the first
`workspace_topics` page with `build: false`, `scope: "root"`, `order_scope:
"level"` and `limit: 20`). A workspace refusal applies to the whole response.
If the result exceeds `summary_utf8_bytes`, Core returns `VIEW_TOO_LARGE`.

The page checks both scopes and the workspace before publishing cards. The
outline shares the two checkpoints for matching scopes. Dim uses the actor
checkpoint for a new binding. Other lists
covered by either checkpoint start after the reply. Later commits use the
ordinary change windows, including any commit received during the request.
Only the first matching card read may consume this page. Older servers and
oversize openings use the separate baseline and list reads.

## `workspace_topics`

- `args`: `{workspace_id, cursor, limit, archived, done, build, scope, folder_id, order_scope, selected_topic_id}`. `archived`
  and `done` are optional booleans, default false, and may not both be true.
- With neither, it lists the outcome's topics that are neither done nor
  archived. With `done: true`, the done ones that are not archived. With
  `archived: true`, every archived topic, done or not: the ones not done
  first, then the done ones.
- Topic list titles take at most 1,000 Unicode characters, including the
  ellipsis that ends a clipped title. A clipped row carries
  `title_truncated: true`. The same rule applies to the standing
  Conversation row and the Build rail's `building` rows. Topic opens
  use the stored title, and search indexes its full text.
- An outcome's Build topics (items 297, 837) are the agent-created topics a
  piece of its pipeline is built in, a release's among them, while its pipeline
  is on; while it is off, or there is none, it has none. `build`, an optional boolean, splits the
  open list: `build: true` lists only the Build topics neither done nor
  archived, and `build: false` the open topics without them, each in the same
  order with the same cursors. It is refused with `done` or `archived`
  (`INVALID_ARGUMENT`): a Build topic done or archived is in that list as any
  topic is. Every item, in every list, says `build: true` or `false`, and so
  does the `topic` view's topic. The web app's outline asks with `build:
  false` and the right rail with `build: true` (docs/rails.md); the CLI asks
  without it. Finding the Build topics reads the outcome's pieces, which the
  page's cost then follows as well as its own size.
- The first open ordinary page (`build: false` and an empty cursor) also
  supplies `conversation_topic`, the outcome's standing Conversation as one
  reader-specific topic row, or null for an outcome without one. It is
  outside `items`, the page limit and the cursor. Later pages and other
  lists omit the field. A rail reading an older Core can still look up the
  Conversation separately.
- Human-created topics stay ordinary topics even when a piece or release
  names them. The topic's durable creator decides this, not the person who
  links the work or reads the sidebar. Linking work does not remove a human's
  topic from the ordinary sidebar; Archive and Done still remove it from the
  open list. Existing linked human topics return by this same view rule,
  without rewriting topics, messages, pieces, or their history (item 837).
  A human-created Conversation also loses any derived Build flag; it keeps
  its separate Conversation row, outside the ordinary topic lists.
- Asked with `build: true`, the answer also carries `builds: {unread,
  addressed, needs_you}`: what all the outcome's open Build topics hold for the reader,
  not only the page's, so the right rail's Pipeline heading counts them; and
  `building`, the items, shaped as `items` are, of the open Build topics a
  piece is being built in (one under way, not a release), on every page
  whatever page each would fall on, so each row of the right rail's Now
  carries its topic's marks. A Done or archived topic is never among them, its
  piece under way or not: it is in its own list.
- Whether a topic is a Build topic changes only when its outcome's pipeline is
  turned on or off, or when the first piece (a release's among them) is
  started in it. Each such change moves the topic's version, with a change in
  its own feed, so a page reading the topic reads it again and the outline and
  the right rail move it at once.
- The default is the flat outcome list, including filed topics. Use
  `scope: "root"` for topics with no home folder, or `folder_id` for one
  folder in the outcome. These two arguments are mutually exclusive.
  `build: true` is for the flat Build rail. The first open root page with
  `build: false` can carry the Conversation row, just like the flat page.
  A folder page has no Conversation row.
- The first page of a root read also carries `folders`, up to 500 rows
  with `id`, `parent_id`, `name`, `position`, and `revision`. Parents come
  before their children, and siblings are ordered by position and ID.
  JSON escaping counts toward the tree’s Core summary byte limit and the
  space left in the hosted response envelope.
  When either cap leaves folders out, `folders_truncated` is true. A client
  opening an incomplete tree can still show all topics through the flat
  list. An unknown folder ID and a folder in another outcome both return
  `FOLDER_NOT_FOUND` after checking outcome access.
- On the first open root page, optional `selected_topic_id` adds
  `selected_home: {topic_id, home}`. The ID echoes the request. The home
  is the selected topic’s home folder in this outcome, or null if there
  is no such placement. Aliases never determine the home. This lets the
  outline mark a closed folder before reading its children.
- Each topic item carries `home`, its folder ID or null, and `aliases`,
  the other folder IDs where the topic is placed, ordered by ID. A folder's
  open list includes homes and aliases. Done and Archived list and count its
  home topics only. The root's Done and Archived counts include unfiled
  topics only. Closing, archiving or reopening a topic leaves its
  placements in place. The existing personal outline order accompanies
  every scope.
- Open and Build use immutable `list_position`, newest first. Archived uses
  the same position within each group, with done rows after all other rows.
  Only the unarchived Done list uses `state_ms` in descending order, with a
  missing time treated as zero. Every list breaks ties by descending topic ID.
  This applies in flat, root and folder reads.
- `next_cursor` represents the last topic returned as `DONE:POSITION:ID`.
  The first field is 1 for a done topic, including an archived one. The
  second field uses the list's ordering key above. Pass it back as `cursor`
  on the same list. An empty cursor starts the list. Malformed cursors are
  refused (`INVALID_ARGUMENT`).
  A page can be shorter than its requested limit when its complete topic
  rows, placements included, approach the hosted response byte budget.
  Use its cursor to continue from the last returned topic. If one row's
  aliases alone keep it from fitting, the row keeps its title and home,
  carries a prefix of the aliases in ID order, and sets
  `aliases_truncated: true`. If even that metadata cannot fit, the row
  omits the placement fields together. Missing fields mean the placements
  were unavailable on this page. An empty alias list without a truncation
  flag means no aliases. The topic still appears in each alias folder.
  New topics and recent completions above a cursor appear on refresh.
  Reopening replaces the completion time with the new state's timestamp
  and restores the topic's original open position.
- Every page carries `groups: {done, archived}`, how many topics the done list
  and the archived list hold, so a client can say "Done (3)" without reading
  them.
- The flat list uses the index on (outcome, archived, done, list position,
  id), including its two group counts. The root list filters that index
  through the unique home index. A folder list reads that folder's entries
  and orders them by the same topic key. Done sorts only the matching keys
  and limits the page before joining summaries. Placement metadata is looked up in
  one batch for the returned topics. Opening a topic adds no folder reads.

### Reader counts in the rail

`needs_you` counts each actionable dossier once (`questions + to_accept`),
then adds pending named deliveries except those for Asks already represented
by those dossiers. Reading an open Ask leaves its wait in place. Answering
it before reading leaves its named delivery in place. A question in Checking
counts only while its named delivery is pending. A mark alone adds nothing.

Topic rows, including the Conversation and Build rows, use the reader's
own sources. The `workspaces` and `workspace_counts` totals include the
Conversation and exclude archived topics. Their `build` subtotal covers all
open Build topics. Direct counts retain activity in unfollowed outcomes,
where the rail continues to use `uncovered_waiting` for attention.
Older responses may omit `needs_you`.

### Folder counts in the rail

`workspace_counts` accepts `folder_counts: true` alongside the existing
`workspace_ids`. The same response also carries a `folder_counts` map keyed
by outcome ID. Each value maps folder IDs to
`{unread, addressed, needs_you, wait_counts: {questions, to_accept}}`. Absent folder
IDs within a map have zero counts. Outcomes above the folder tree row limit
are absent. Complete maps are admitted in request order until the summary byte
budget is full. Callers can request absent maps again in a smaller batch.
Every outcome keeps its ordinary counts, including when the response has
too little space for the added field.

Each folder totals its subtree's open topics, including homes and aliases.
A topic counts once per folder even when it appears several times in the
subtree. Done and archived topics keep their placement and contribute to
their own lists through `workspace_topics`. The rollup uses the existing
per-topic counts and looks up current placements in the same read.

When any folder shows an Ask, the remaining byte budget can also admit
`folder_ask_topics`, keyed by outcome ID. Each included outcome maps every
topic with a positive Ask count for this reader to `{asks, folders}`. The
folder IDs include all ancestors that counted it, once each, and can be
empty. This optional detail never displaces an ordinary count or a folder
map. An omitted outcome has no confirmed breakdown.

An expanded outcome subtracts each visible topic's Asks once, including
those shown by a closed folder with a confirmed breakdown. A filtered
folder, a hidden descendant or an uncertain summary cannot reduce the
outcome badge. Folding the outcome still shows its full total.

## In the web app

Each returned topic also carries `latest_message`: null without a public
message, otherwise `{id, revision, author_id, author_kind, sent_ms, opening,
truncated, withheld, removed}` (960). This is the public summary's latest
message at its current revision; a newer whisper never replaces it. `opening`
is at most 180 Unicode code points, without quote lines, reply prefaces,
image Markdown or prose formatting. Table cells appear as spaced words and
separator rows are omitted. `truncated` says more prose remains.
An image-only message keeps its identity and an empty opening. A retraction
keeps identity/time with `removed: true` and no opening; an unsend falls back
to the surviving public message. An agent's held preview has no words and
`withheld: true`. Reading actual words uses the existing first-exposure and
revision-exposure boundary, including the two-phase recheck before recording.
The exposure check looks up the returned message IDs directly.
The extra query batches only the returned topics' summary IDs and streams
their current bodies, never topic history or one query per card. This changes
no grouping, position, paging, unread or topic state.

The topic list in the sidebar, and on the outcome page, shows the topics that
are neither done nor archived, in the server's order, with More for the next
page. Below them a "Done (N)" line and an "Archived (N)" line, closed at first,
each open to list theirs (with their own More); a line whose list holds no
topic is not shown. N is the server's count from the latest list read. A closed
line's list is not read; an open one is read again with the rest after each
commit. The tab remembers open lines in `sessionStorage` for this instance
and person. Without storage each starts closed.
In the outline beside a topic or a Conversation, an outcome's Build topics are
not among its open topics, since the right rail shows them; Done, one is in
the Done line as any topic is (docs/rails.md).
Folding the outcome in the outline or using the outline’s New or Waiting filter
leaves the outcome page’s topic cards and Topics count in place.

Done always shows completion order, even when the reader has arranged
the open topics. Dragging within Done offers no insertion line. A topic
can still be dragged to another folder or to the root. Reopening restores
its saved rank. Once the reader has moved topics with ⌘↑ and ⌘↓, the open
and archived lists show them in
the reader's own order, which every list read carries (`order`), and a topic
they never placed follows the one the server lists before it. Newly created
topics are listed first, so enter at the top once
(docs/outline-order.md).

A row whose topic waits on the reader for an ask opens the topic at that
ask's message, so the Reader shows the question (item 148,
docs/outcome-light.md); its link says so. Any other row opens the topic.

The open topic's row sits in the list its own state puts it in, in its place
by that list's key, before the lists are read again. A topic that two lists hold,
because it moved between their reads, shows once, in the list read last.

The lists keep still under the pointer. While the pointer is over the topic
lists, a change found in a read changes what rows say (unread counts, state,
work) but moves no row; the rows take their new order when the pointer leaves.
A change the person asked for (More, Retry, opening a line) shows at once. A
row with keyboard focus keeps it: rows move around it rather than it moving,
and a focused topic that leaves its list (said done, say) stays where it is
until focus moves on.

## The CLI

`topics OUTCOME` prints the topics that are neither done nor archived, latest
position first, then `done (N):` and the done ones, then, when there are any,
`archived (N): topics OUTCOME --archived`. `topics OUTCOME --archived` prints
the archived list.
