# A dossier below More (355)

Swipe right on a dossier title to close it into Dossiers for you.
On a laptop, swipe 80 pixels across with two fingers on the trackpad.
Hold Command to archive or Shift and Command to move the dossier to Trash.
On a phone, swipe the title at least 80 pixels to the right and lift.
Use the menu for Archive or Trash. A closed row in Dossiers
flashes on a right swipe and returns to the feed and lands at its title on
a left swipe of at least 80 pixels. An open row springs back after a left swipe.

Click or press Return on a row in Dossiers to reach its title. When the
title is already fully visible below the pinned header, the press closes
the dossier for you, keeping its row in Dossiers. A press on the closed row
brings the dossier back and lands at its title. A popup covering the feed
closes for the jump or return. The unread count still lands at the oldest
unread message. Quiet and Bring back update the feed and row before the
write answers. The row stays in place, and Bring back returns the card at
its saved position in the feed. The notice offers Undo after confirmation.
A refused write restores the previous state. The card flies to its row in
440 ms and returns in 300 ms. With reduced motion
the move happens at once.
Swiping a starred message closes its dossier. Swiping another message folds it for you. The menu offers Archive
and Bring back. The dossier menu describes what happens to a starred
dossier when closed. The Reader’s ⋯ omits this action. Command-Z
reverses the act. More works even with no older page. On desktop with Dossiers
open, swiping a dossier into Dossiers from the feed makes its rail row current
at release. Focus moves to that row when the flight lands, using only the
rail's scroll. A newer press, key or focus change keeps its own focus while
the swiped row remains current. Archive, moving to or out of Trash, and removing the star that kept a dossier on show use one-line
notices with Undo. A long name is shortened on screen and available in full
to assistive technology.
The Reader offers the same act as an archive button beside the message's star,
labelled with the count of the messages that move with it, the page's one stack
of the dossier, its first message loaded or not, and any older message of it
Earlier messages showed where its button was (items 378 and 550,
docs/reader.md). The page's New message composer at rest sits between the last
dossier above More and the More line (item 465).

The choice survives reloads and devices. Existing unread messages and the
reader's own new replies do not bring it back. For a person reading, a
newer visible message from someone else brings it back when it names the
reader or answers one of their messages. Read state, answers and other readers
never change. Links, search and Waiting can reveal a message without removing
the choice. Explicit Bring back clears it. A star changes where the archived
dossier is listed while preserving the archive boundary.

Command–Right Arrow closes a dossier into Dossiers from its chevron, a
message card, or a folded message row in a topic or Conversation feed.
With a reply picked, it closes its containing dossier. Press Command–Right
Arrow on a closed row in Dossiers to archive it. To archive directly from
the feed, press Control–Command–Right Arrow on a card, cover or title.
Writing, open menus, other controls and the Reader keep their keys.
Command-Z undoes the last action from the feed or rail, including Archive,
Trash or a move.
Command–Down Arrow moves the dossier down in the reader’s order, as
“Move its stack down” in ⋯ does.

## Core

`stack.aside`, target `{message_id: root}`, expected `{aside_revision, authority}`,
args `{through: integer|null, key?: number}` (the optional key restores the exact position on Undo) records an append-only personal message act.
`through` is the newest message of the dossier the page had seen before the
move; null brings it back. It cannot be later than the newest message the
reader can see in the topic. A target which is no longer a
visible root is refused as STACK_CHANGED, so a concurrent join cannot hide a
different dossier. Retry uses the same operation identity; ordinary act revision
fencing prevents a late Undo from reversing another device's change.

`stack_positions`, args `{topic_id, message_ids:[up to 100 ids]}`, returns
`items:[{message_id, stack_position}]`. When capabilities list
`dossier-reading-v1` in `read_formats.dossier_reading`, a person can pass `reading: true`
to include `for_reader` and `unread` on each item. These are the New
eligibility and pending-delivery facts after the current joins, so the feed
can update them as it reads positions. Personal marks remain separate.
Topic-message pages also carry
`stack_position: {order_key, order_tie, order_entry_key, root_id, through, aside_revision, below, name, name_revision, join_revision, placed, place_revision, places, cover, cover_revision, starred, at:{messages,acts}}`,
where `name` and `name_revision` are the dossier's short name as its first
message holds it (docs/reply-stacks.md), so a page holding only replies shows it,
and `join_revision` is its first message's join revision, so such a page joins
the whole dossier fenced as Core holds it (item 550). A position also carries
`joined_source_id`, the ID of one current, readable joined source, when the
dossier has any, even on a page without the source. Its removal triggers a
refresh to check for another source. A reply alone or a previous
join that has been split back out leaves this field absent. `placed` and
`place_revision` are the reader's own place for the dossier, on its first
message, and its revision: such a page sorts the dossier by it and places it
fenced on it, whatever of the dossier it has loaded (item 550). `places` lists
the reader's own places on the dossier's other messages, each `{message_id,
placed, place_revision, at_ms}`, the most recently set first: before item 550 a
stack was placed on the message heading it, a reply or a stack later joined
into the dossier, and while the first message carries no place the page sorts
the dossier by the one set last.
The `cover` and `cover_revision` carry its cover ([dossier-covers.md](dossier-covers.md))
from the first message the reader can see, so replies alone show it and a reader
outside a whispered first message is never given its cover.
Membership follows the latest shared join, otherwise same-topic reply ancestry,
including ancestors outside the loaded page; inaccessible ancestors terminate
it. Joined dossiers use the destination root's choice. Splitting restores the
source root's choice, subject to its newer replies. No body or hidden ancestor
is disclosed.

`at` is the snapshot a position was read at: `acts`, the newest act in the
topic the reader hears of (their own and the topic's, on messages they can
see), and `messages`, the newest message the reader can see in a dossier put
aside (0 for one that is not, since no message moves its position). A whisper
the reader is outside moves neither, and neither moves for a message outside
the dossier, so a page of earlier messages reads the same however the topic
grows. A later read has more acts, or as many acts and more messages: while
the acts stand still a dossier only gains messages, and a split, which can
leave it fewer, is a later act. The page keeps the later of two reads, and
draws the stacks again only when `root_id`, `through`, `below`,
`aside_revision`, `name_revision`, `cover_revision` or `starred` changed: a later `at`
alone moves no dossier.
A stack takes a position only where the page's own reading of it agrees: the
position names the stack's first message, or that message hangs under one the
page has not loaded and the position names none inside the stack. A join or a
split, before Core answers it and until its messages are read again, leaves
the positions read before it on the messages it moved, so none of them names
the stack's dossier or takes its rename. The page reads the positions again
once Core answers a join or a split, as after an aside or a name, and each
row of such a read places its own message.

A root's newer visible messages are checked through indexed reply/join edges,
not by scanning unrelated topics or by relying on the browser's loaded rows.
The UI rereads positions for its bounded loaded ids on shared or personal acts,
and draws what the acts and positions it read changed even when a later read
of that refresh fails, since the retry then finds nothing new;
new message pages carry the current position for their root. An act on a root
the page has not loaded is sent for one stand-in kept for that root, so it
learns the revision the act before it left: Command-Z at once after a move is
fenced on the move's own answer, as on a loaded root.

## Archived dossiers with a star

Archive and stars are personal and independent. Archive accepts a dossier
with a starred message. Starring or unstarring an archived message leaves
the saved boundary and its revision alone. A newer visible message that names
the reader or answers one of their messages returns the dossier. The reader
can also choose Bring back to return it.

Core positions include the reader's visible starred message IDs for the
dossier, including messages outside the loaded page. In a topic or
Conversation, a starred dossier keeps its place in Dossiers when archived.
The feed and Archived exclude it, and its tagged row carries the same kept
state. Removing its last star moves it to Archived.

Schema 38 adds `aside` to the existing act table plus reply/join edge indexes.
Upgrade preserves act ids, revisions and the sequence high-water mark. Downgrade
to 37 refuses if any aside row exists, even if brought back later.

For an unloaded Reader source, `stack_positions` also returns
`has_other_messages` on each position: whether its dossier has another
message this reader can see, through the same indexed reply/join edges.
This distinguishes an unnamed root with replies from a singleton without
loading history; whispers the reader cannot see and replies joined elsewhere
never count. The field is computed once per root in this scoped view.
