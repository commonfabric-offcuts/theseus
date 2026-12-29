# Dossier order

New dossiers and dossiers with a visible new reply from someone else enter at
the top of the reader's open order (415). A closed or archived dossier
returns there for a message from someone else that names the reader or
replies to one of their messages. While it remains closed or archived,
Core records a general reply as already read for that person at publication.
It adds no New count in the rail, topic or Archive, even after Bring back.
Once the dossier returns, later replies count as usual. Agent deliveries
keep their usual rules. The reader's own replies leave their order
and Archive boundary alone. The feed and the Dock share the same saved order. A kept starred dossier that returns appears once and keeps
its stars. Personal moves
and shared joins still use the canonical root (550).

Core keeps a personal numeric order key by topic and canonical dossier root.
An explicit migration freezes the existing reader's effective order (latest
non-own activity, root placement, or latest legacy placement), without rewriting
messages or acts. Reads never initialize records. Publication raises the
canonical root with one indexed position write per eligible reader in its
own transaction. Star and unstar leave order keys alone, and a manual Bring
back returns an archived dossier just above More. The revision-fenced
`stack.place` command moves a key, retaining operation retries and Undo.
Schema 49 adds `dossier_order`. Its downgrade is refused once it holds positions.
Each position carries `order_key`, `order_tie` and `order_entry_key`; partial pages use the same root's key. Changes remain actor scoped.
An agent edit that makes a counted human delivery newly unread returns its sleeping
canonical dossier to the top and clears the archive boundary. That act advances the aside
revision; reading the edit later never reverses admission.
No browser storage supplies order authority. The migration and each publication
keep actor visibility; a private reply never changes an outside reader's key.
The 48→49 freeze owns its historical whisper, join ancestry and placement
rules. It does not call current removal-aware projection helpers: those rules
must still run before the later removal tables exist.
A new reader with no prior position uses the root's sequence until their own
move or a new admission. Reset position restores the last admission position.
Archive Undo carries the former key as the optional `stack.aside` argument
`key`. Core checks the aside revision and the rank left by the archive action
before restoring the key. A reply that raised the dossier in the meantime
keeps the newer position.

## Reading defaults (2098)

A person's `capabilities` and HTTP bootstrap include `dossier_settings` with
`revision`, `view` (initially `cards`) and `count` (initially 7). Settings ›
Reading sends `dossier_settings.set` with an empty target,
`expected.settings_revision` and either or both of `args.view` (`cards` or
`chat`) and `args.count` (5, 7, 15 or 30). Only a person can write their own
settings. The receipt returns the three public fields and `changed`. A change
increments the revision once and publishes a private actor change. Retrying
an operation or setting the same values does not advance the revision.

The topic's Dossier views menu sends `dossier_defaults.set` with
`target.topic_id` and `expected.default_revision`. Selecting the Settings
value sends null for that field to follow Settings again. An omitted field
keeps its previous choice. The dossier preview in `topic_opening` and
`topic_dossiers` contains the effective `default_view` and `reply_count`,
the topic's `default_revision`, the same snapshot's public `dossier_settings` and
`dossier_overrides` with the nullable topic `view` and `count`. This lets the
client apply changes immediately even if a topic choice happens to equal
the old Settings value. Device reset leaves these account choices alone.

Core stores a reader's choices in metadata under `dossier-settings:<reader>`
using the same escaped reader ID as topic defaults. Only a change of view
records the highest message sequence at that point. The canonical root
uses the last topic choice strictly before its sequence, or the reader's
choice at that sequence if the topic followed Settings. A view picked on
the dossier itself wins. Reply count always uses the current effective value.
Legacy topic histories started at Cards. Their Cards entries and count of
7 mean follow Settings. New topic histories start at null, so explicit
Cards and 7 remain distinguishable. Histories and sequence boundaries stay
in Core. One settings row is shared by all topics in a read snapshot.

## One dossier at a time (1228)

The signed-in person's `capabilities` view and HTTP bootstrap include
`steady_dossier_order`, with `enabled` (boolean) and `revision` (integer).
Registration saves One dossier at revision one for a new person. A person
without a saved preference still gets Feed at revision zero. A client sends
`dossier_order.set` with an empty target, `args.enabled`, and
`expected.order_revision` from that read. Core sends a private actor change
of kind `steady_dossier_order`, with the actor's ID and the new revision,
so other devices can read the preference and refresh their dossier pages.
The setting follows the person across topics. Each command sets a value,
so a redundant set or an exact operation retry leaves the order alone.

Enabling clears that reader's saved ranks in the same transaction as changing
the preference. Each visible canonical root then uses its original sequence as
its initial position. Earlier placement acts retain their revisions for
retry and conflict detection, and no longer supply a position. Later hand
moves stay in place when an open dossier
receives a reply. New dossiers still open at the top. The first qualifying
reply after an archive returns its dossier at the top, using the existing
visibility and archive rules. Turning the setting off preserves the saved
positions from which ordinary reply lifts resume. This uses existing storage.

When the switch is enabled, a person can send `stack.clear_new` with
`target.message_id` naming the current dossier root and
`args.through_message_id` naming the last observed message in that dossier.
Core checks both messages in the same snapshot. It clears the person's New
deliveries and marks through that message, including folded or unloaded
replies, and returns their counts in `cleared_new`. The operation leaves
placement and open asks alone. New in other dossiers or after the boundary
is preserved. The transaction publishes the ordinary private delivery and
mark changes.

The exact unmodified LIVE94 public Build is frozen in
`tests/fixtures/item_731_original_web.{json,tar.gz}`. Native comparisons run it
on the isolated candidate Core records, then restore every candidate public
byte. Three Core record/routing/return mutants run one focused file each in
fresh Python caches, restore bytes and run a restored control.

Native cases named `item 415` measure actual dossier identities and order.
They exercise personal moves, Archive, and starring, and capture
unmodified before/after pages at 320, 375, 390 and laptop widths in both themes
and engines. Desktop WebKit is engine evidence, not a real phone.

### Single-dossier workflow (1230)

The center and Dock view provide the active root, the newest message displayed
there, and the full ordered Dock. The workflow registers on the view before
the initial feed is admitted. The setting control becomes available when
the view and the workflow are both present.

A swipe right, ⌘→ from the center, or the dossier’s close button puts it away
through the newest displayed message. Hold ⌘ during a desktop swipe for the
existing Archive action. The page remembers passed-over questions across
topic switches until reload. It looks for the next open question first and
then New, across the full Dock. The caught-up page offers newly arrived
dossiers for the reader to open. Reply uses the active dossier’s saved reply
editor, and Dossier uses the regular topic draft. The one-dossier Dock reads
each page with `one_dossier: true` to get the number of open questions, the
sequence of the newest unread member, and the signed-in reader’s saved reply
indicator for this topic. Those extra fields let the Dock show a pencil
before the dossier is loaded and let the queue ignore New marks already
cleared by putting it away.

On opening a topic, the center can use a choice established by the held
dossiers or the first Dossiers page. A visible question has priority over
any question further down. A New row needs confirmation that there are no
later questions. A missing link target, a saved dossier outside the page,
or a possible grouped notice still needs the complete list. When the
choice is known, the reader can use the center before the rest of the
list loads. Dossiers publishes the complete list together, keeping the
remaining pages out of the first frame. Wheelhouse waits for a confirmed
caught-up page to paint.

In Single Dossier, this tab remembers the dossier you left open for each
topic, reader and instance. Returning to the topic restores it even after
you have read it or posted it yourself. A direct link takes priority.
Putting a dossier away clears that choice. The center checks the open list
before restoring a saved dossier. If you archived or trashed it on another
device, you see the next open question, the next New dossier, or Caught up.
The same rule applies when a live update removes the dossier you are
reading. You can still choose a kept archive in Dossiers. Undo can return
you to that choice.

In One Dossier, swipe to close, hold ⌘ to archive, or hold ⇧⌘ to move the
dossier to Trash. All three start from the position of the dragged card.
Trash flies to the lower corner, since its row leaves the Dock. Undo and
a refused write restore the original dossier unless you chose another.

Before a swipe, the next dossier is laid out off screen. On
release, a copy leaves from the drag position and follows a fixed path for
440 ms. The prepared dossier fades in beneath it. If the next dossier is
still loading, the copy leaves on time and the new dossier fades in when
available. The Dock, focus and background layout updates wait for landing.
If a Dock clear is still pending, each following swipe flies immediately.
These choices save in order. Undo can cancel the latest swipe before its
write starts. If a write fails, the card finishes its flight and returns
to the center unless you chose another dossier. Later unsaved swipes
are cancelled, their dossiers return to the list, and a notice explains
what happened.

A queued Archive only clears New through the last message observed at
release. A later reply addressed to you stays New and brings the dossier
back. If the dossier joins another or its archive status changes while
waiting, Archive is cancelled. The new parent stays where it was.

Only a confirmed clear changes the queue. Reopening a dossier during that
wait keeps the reader’s new selection. Reduced motion skips the flight.

In this mode, sending a new dossier to the topic on screen opens the
confirmed post in the center, including when the pencil’s `#` picker names
that topic. Scrolling or pressing a key while the send completes does not
cancel the opening. Choosing another dossier or leaving the topic takes
precedence. A post to a different destination keeps its Open dossier link.

### Wheelhouse

When the center is empty and there is no new arrival, Wheelhouse shows the
latest summary for this topic below the caught-up heading. The outcome's
target appears once, inside the card. The graph spans the last 24 hours.
Dots mark open questions for this reader, ticks mark new dossiers and
diamonds mark deployments. Shading starts at this reader's previous look
at the card on this device. A plus after a count means the activity read
reached its limit.

The card uses the current questions and their answer controls. Each Log
link opens its dossier in the center. At work names the active participant
Core most recently saw working in this topic within the hour. Before the
first summary, the ordinary caught-up choices remain available. A new
arrival takes precedence over the card.
