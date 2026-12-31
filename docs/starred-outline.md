# Starred dossiers in the outline (715)

Under each loaded topic row in the left outline, show the reader's starred
dossiers, newest star first. Stars on several messages of one dossier produce
one title, identified by Core's canonical dossier root, never by its name.
Use the shared short name, or the same first-message preview as the feed when
that name is empty. A star and the theme's warning-text color (`--warn`) distinguish the child row.
The existing right rail's starred messages retain their existing meaning;
there is no second dossier group.

Extend `stars` with optional `topic_id`. Core checks access to that topic and
returns the existing bounded, cursor-paged stars, scoped to it. Each item in a
scoped answer also carries `dossier: {id, name, body, attachments}`: the visible
canonical root, its shared name (a string), and a bounded current preview of
its first message and attachment names. No note or draft is read. Unscoped
answers keep their current shape. Pagination remains by star ID; the outline
deduplicates dossier IDs across the pages it has read. More starred dossiers
under a topic reads the next page. Refresh rereads the extent already loaded.

The outline starts a topic's star reads when its row comes into view. Folding
a parent hides its children. Scrolling to a loaded row reveals its children
without fetching stars for the rows farther down. On a topic open or switch,
outline star reads wait until the startup recovery pass finishes. The first
read can cover up to twenty visible parents, five stars of each kind per
parent, under the usual summary byte bound. More uses that parent's own cursor.
A More press on a retained row during recovery waits for that pass. It pages
once if the run, reader, authority, topic and cursor still match. A newer
navigation choice retires the waiting press. If the continuation loses contact,
it keeps the same cursor for its retry. A session refusal clears the visible
rows. Retry revalidates the earlier pages and publishes them together with
the requested continuation once both reads have succeeded.
The commit feed still refreshes affected titles. If an affected row is outside
the view, its refresh waits until it scrolls back into view. A forbidden read
removes its titles. A transient failure keeps the last confirmed titles.
Lost contact waits for a newer answer. For other transient first-page
failures, one clock retries visible topics after 2, 8 and 30 seconds.
If those attempts fail, one “Starred items didn't load · Retry” line appears
below the open topic list. Retry reads visible failures together in the
foreground. Background retries continue every minute until success. If
you press Retry during a background read, one foreground batch follows
for visible topics that still report a transient failure.
Hidden rows wait for their return. A failed More has its own “Couldn't
load more · Retry” at the original cursor. Busy reads keep existing titles and controls,
with aria-busy. A new page or actor starts with no cached titles from the
previous one.

Core advertises `outline-star-pages-v1` under `read_formats.outline_star_pages`.
The `outline_star_pages` view accepts `topic_ids` in outline order. Each
returned item pairs its `topic_id` with the usual scoped `stars` and
`memory_stars` pages, or an error for that topic. When the combined byte
limit leaves a suffix unread, `next_cursor` is the last topic included.
The client then requests the remaining visible topics. An older server uses
the original scoped views for visible rows.

Rows join the outline's single Tab stop and native arrow navigation as children
of their topic. Return, a click or a phone tap on the title or unread badge
opens the reader's waiting Ask in that dossier, then the oldest unread
message if no Ask waits, then the newest visible message if all are read.
The root still identifies the dossier for copied links and new windows.
The page checks the reader's waits on demand when the parent topic can
have open questions. While the star refreshes or a live change to the
sidebar or open topic is pending, the page checks for a waiting Ask again,
even from another topic when the row shows none. A row kept through a
topic switch needs this check until the new sidebar refresh completes.
If no Ask waits, `dossier_oldest_unread` confirms the current unread
destination before the page chooses the newest message.
A current, fully loaded dossier on the page uses its highest message
sequence. A partial, stale or absent dossier requests the root and newest
reply with `topic_messages`. Core follows indexed reply and join
links within the dossier. The feed retains its separate topic paging ranges.
A filled marker names a starred dossier when a reply carries the star, and
the first message's toggle keeps its own meaning. The dossier is revealed
for this visit, scrolled into view and selected as by the arrows.
No Reader or reply box opens (item 780;
[landing contract](starred-dossier-landing.md)). Leaving the topic uses the
existing writing guard. An already-open same-topic Reader retains its source
and writing; landing opens no additional presentation. Children never reorder their
parents, act as topics for reorder/write, or expose another reader's stars.
An empty list adds no heading, placeholder or decorative control. This is a
read-only navigation surface: it introduces no saving operation. Read-only
outcomes use the same reading path; guarded navigation keeps exact writing
and its destination. No schema or migration changes are needed.

## States and checks

`tests/outline_stars_native.mjs` runs only under the `item 715` family of
`native-rail` and `native-webkit-rail`. Each state is checked at 320, 375, 390
and 1280, light and dark: available (long, equal and empty names), empty,
live rename/star/unstar, reading/busy, automatic transient recovery, refused
read with Retry, keyboard, read-only outcome, folded parent, unloaded parent,
same-topic unsaved writing kept per source, cross-topic unsaved writing that
refuses leaving until saved (then reaches the actual destination), and actor isolation with real denied
membership. The distinct text must meet 4.5:1 contrast. Measured layout uses
named 2px geometry and 0.75px touch tolerances; an absent 14.4px indent and a
30px target still fail. Source mutants break indent, touch size, distinct color
and canonical navigation and restore exact bytes before their native controls.

There is no saving state: this element performs reads and guarded navigation,
never a new write. Existing star/name writes remain on their existing surface.
The busy state here is a read in flight, not a promised star/name save. Empty
adds no visible row. Denied membership removes titles; a transient read error
keeps confirmed titles and retries automatically. Core checks also
exercise whispers, private notes, removed membership, joined roots and paging;
Node checks fence stale reads and preserve distinct real IDs across pages.

The destination oracle observes the actual Reader source and the reply editor's
source/destination after a native press, not a message parameter in the URL:
opening a Reader consumes that parameter. Folded/unloaded checks first reveal
and press the real child. Actor-isolation ends after its own denied-actor
assertions, and failures capture state and screenshots before owned pages close.
The route mutant opens a different real root, must fail that identity oracle,
and is restored byte for byte before a passing control in the same engine run.

## Notebook pages (792)

Personal page stars use a separate bounded `memory_stars` stream. They share
the loaded topic parent's outline navigation and failure behavior; their row
opens the actual page as it stands. Outcome-scoped pages appear under an
explicit Conversation parent within their outcome. A `memory_stars` page
includes `outcome_notebook_id` when that outcome Notebook was readable for
the query, even if the page has no results. When Retry rebuilds a cleared
prefix, the exact continuation confirms which outcome Notebook rows may be
restored. Current titles follow
revisions, and deletion removes the projection without erasing any reader's
star. See [Notebook page actions](notebook-pages.md).

## Pictures (1416)

A picture star belongs to one reader, topic, message and attachment. The
`image.star` command takes those last three IDs in the target, a boolean
`starred` and the expected `star_revision` for that picture. A message
`source` with pictures includes the reader's `image_stars` states. Undo is a
second fenced change. Only the reader gets the `image_star` change for the
topic. The ordered index and revision fences use private keyed metadata. Each reader
can keep up to 1,024 active stars per topic. Inaccessible entries yield their
space when the index is full.

The first five pictures share the existing `outline_star_pages` request.
`image_stars` takes a topic ID, optional exclusive cursor and page limit.
It verifies the current topic, whisper audience and attachment before showing
a name. A removed message leaves only a removal placeholder. The list follows
dossiers and Notebook pages. A click opens the picture page. Option-click
opens or raises the picture window without changing pages on a wide screen.
On phones, hold the row for its menu.

## Desktop jump sheet

On desktop, Command K (Control K off Mac) opens a temporary search sheet.
In an editor this key still inserts a link. Add Shift to open the sheet from
an editor. Escape backs out of an agent before closing and returning focus.
The search field stays in place as results change. The list grows below it
until the sheet fills 86% of the window height, then the list scrolls.
It starts 7% down the window and is at most 660 pixels wide.
Message choices use the existing dossier landing route at the selected ID.

With an empty search the sheet shows up to three messages under **You sent**,
then three under **Sent to you**, followed by **Agents today** and Starred.
Return opens the newest sent message when there is one. Typing hides both
groups and filters agents and stars. Clearing the field brings the groups back.
The reader’s messages appear in black outlined bubbles on the right.
Incoming bubbles sit on the left with the sender’s name in bold. A single
line above each bubble shows names, time and dossier. An earlier message
also shows its date. The bubble holds up to two lines of words or the first
available filename for a wordless post. Drilling into an agent uses the
same presentation. Each option’s accessible name starts with the sender
or recipients, then gives the words or filename, dossier and time.
Agent totals and stars remain plain rows.

A white outline identifies the selected bubble. The whole row opens it.
A stationary pointer does not change the selection when the sheet opens
or redraws. Moving the pointer selects the row under it.

A single `jump_today` request with `recent: true` and `time_zone` reads the
two groups across days. It takes no search, limit or cursor. The groups use
publication sequence, including the reader's posts to people or a whole topic.
Incoming messages name the reader, whisper to the reader or reply to the
reader's public message. A message that qualifies twice appears once.
Core seeks the author's posts, addresses in readable topics and replies to
the reader's public posts, then loads current words for at most six results.
Removed and withheld messages cannot take a place. These results never
contribute to the agent counts.

The sheet reads `stars` in star order with `jump: true` for the canonical
`dossier_id` and `dossier_title` on each visible message. A star on the
opener represents the dossier. A starred reply also shows its own excerpt.
This option is for the cross-topic list. Other star responses are unchanged.

The regular `jump_today` read takes an IANA `time_zone`, optional `limit` and the preceding
page's opaque `cursor`. Core chooses the current local date and seeks only
that day's timed publications. Each visible exchange has a message ID,
sent time, sequence, current words, topic and dossier, a direction relative
to the reader and a list of agent peers. Direct replies and named recipients
count once per peer, including agents added by an edit. A private exchange
belongs only to its two participants.
An unaddressed Conversation item goes to the coordinator. Merely sharing a
topic does not count. Removed messages are excluded. The sheet groups the
pages by agent, counts sent and received messages separately, and orders
messages by sent time then sequence. The sheet retains no cross-session index.

Pages carry the first 1,024 characters of current text. When any text is
longer, the sheet also asks for a case-insensitive match against the complete
current text with the optional `search` argument (up to 256 characters).
That request returns the same permitted rows with a match flag. Changing
the query cancels the previous search. Closing the sheet cancels all reads.
New messages appear on the next opening. Arrivals alone do not change an
open list. Every retraction, even outside the visible results, triggers a
fresh read because the removed message can be the parent of a listed reply.
The sheet supplies the highest opening sequence as the inclusive `through_seq`
bound on recent rechecks (zero for an empty result). Core applies the bound
before each limit, while rechecking current visibility, words and files.
The sheet also excludes later arrivals from refreshed agent totals.
A gap in updates, a message edit, a file change, a dossier move or a change
to workspace or topic access also clears the old rows before rereading.
The sheet keeps the query, level, selection and scroll position. If the
selected result disappears, the next result takes its place, or the previous
one at the end. A failed recheck closes the sheet and restores focus.
