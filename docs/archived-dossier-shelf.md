# Archived dossier pages

The Archived shelf reads `dossier_archive` for the selected topic and
authenticated reader. Its compact results include the canonical root,
display name or short excerpt, reply and New counts, archive revision,
and the reader's order key. They stay outside the feed's message runs.
Done, Archived and Trash share a row below the dossiers. Each nonempty
list has a button with its count. The row disappears when all three are
empty. Lists start folded and remember their state on this device. On a phone the
In this topic sheet keeps its full height as the lists open and close.
While Archived is open, use ⋯ to choose Grid, List or Auto. Auto uses Grid
through 18 dossiers and List above 18.

The Archive button, ⌃⌘→ and the dossier menu remove an unstarred row
from Dossiers before the dossier flies to its replica or the folded Archived
button. On a phone or with the destination out of view, the flight ends
at the lower right corner. Reduced motion skips the
flight. Single Dossier shows the next question, then unread work, or Caught
up while the save runs. A refused save or Undo restores the row and the
previous dossier unless the reader has since selected another dossier.

Single Dossier reuses the prepared next dossier and puts a copy of the
outgoing one on the shelf. Layout and live refreshes can wait for landing.
If the saved position still matches the Dock row, the Dock removes that row
and adjusts its count locally. A new reply, changed star, filtered list or
newer position still goes through the normal refresh. If a live act arrives
first, the Dock waits up to one second for a matching receipt. A different
version or a refusal triggers a fresh read. Undo restores the
old rank until the next read, keeping any newer count and leaving New cleared.

`dossier_archive` accepts an optional
`fold`. Use `"done"` for dossiers with an `aside_done` mark and `"archived"`
for those without one. Omit the argument for the combined list. Other
values, including null, are invalid. The filter applies before the page
budget. Reuse the same fold with the returned cursor. The cursor
and `remaining` refer only to that selection.

A new Done mark records the completion time in Unix milliseconds as
`done_ms` beside `done` on the personal aside. The confirmed `stack.aside`
result includes both fields. Archive rows, message acts and stack positions
expose them as `aside_done_ms` and `aside_done`. A later acknowledgement
can advance the archive boundary without changing the completion time.
Repeats and acknowledgements keep older undated marks undated. The time
field is absent for those marks because the latest act may be a later
acknowledgement. Bring back followed by Mark done starts a new completion.

Read Archive candidates through the existing reader-act index. In topics and Conversations,
dossiers with one of the reader's stars are kept in the Dock, leaving
the Archived page and its remaining count. The dossier menu’s Mark done
uses the same Archive placement and shows ✓ Done before the name, on the
shelf or in the Dock for a starred dossier. Marking a hand-archived dossier
done keeps its place. Undo restores the previous placement and removes the
Done tag. Bring back also removes the tag. An Ask choice that includes Mark
done keeps its existing shelf placement and retains the reader’s stars.
The cursor carries the tier, key, tie and root sequence. Within a visit a
just-archived dossier can still go first in its tier for the existing shelf
animation. A continuation can be present on a page
with few or zero visible results when older Archive records still exist.

The query limits the number of roots it checks after sorting. The existing
reader-act index visits that reader's Archive records to filter the topic
and sort their metadata. Canonical ancestry,
whisper visibility and the existing latest-other-author rule decide which
roots still belong on the shelf. New counts probe only the returned
dossiers' members with the current delivery and mark rules. A bounded
lookahead yields an exact Archived count and “Show N more” when available.
Otherwise the count is omitted and the button says “Show more.”

Bring back uses the existing revision-fenced `stack.aside` action. For a
root outside the feed, a successful restore opens that dossier with the
existing bounded dossier landing. A reply from another author can return
the dossier while an earlier shelf page is visible. Feed and archive
refreshes discard stale shelf rows and keep the archive cursor separate
from the feed's older-message cursor. Terminal removal clears its shelf
row immediately. Loss of topic access clears the shelf and rejects
responses begun before the access change.

## Done and Archive at a reader’s request

When a reader asks an agent in writing to mark dossiers done or archive
them, the agent runs `aim-next archive-dossier ROOT --for READER --request MESSAGE`
once for each requested dossier, adding `--done` to mark it done. The agent
reports what it changed in a reply to the request. Core accepts
`stack.archive_for` with `request_id` and optionally `done: true`. Omit
`done` for Archive. A retry uses the same operation ID and arguments.

Core checks the current request revision, human author and agent addressee.
Both must still be able to read the dossier and agree on its root. Dossiers
in the reader’s Trash are unavailable. In the request’s topic, any dossier
that already existed at the original send qualifies without a list of links
or particular wording. Editing the request cannot extend this grant.

An explicit request such as “Please archive dossiers m-… and m-…” can
also name dossiers in other topics. Use the first message IDs or site-relative
links of the form `/?topic=TOPIC&message=ROOT`. With a copied full URL, use
the ID from its `message` field.

The shelf shows “Done by” or “Archived by” with the agent’s name only
while that action is current. When the reader marks an agent archive Done,
the visible and spoken labels show personal Done. The saved archive request
stays in the record for Undo, which restores “Archived by” with the agent’s
name. A later personal archive also has no agent credit.

The record keeps the request ID, current revision and exact text, the revision
that authorized the dossier, and the acting agent. The boundary is the
newest shared visible member at the original send for a topic grant. For
an explicitly named dossier, use the first revision that named it continuously
through the current request. Adding an explicit name in an edit uses that
edit’s boundary. Both actions clear the requester’s unread deliveries and marks in
that dossier through the same boundary. The command receipt reports the
boundary and counts only cleared messages in that dossier in the agent’s view
in `cleared_new`. Other readers keep their unread state, and later replies can
still return the dossier. For edits predating the recorded boundary, only
replies with a timestamp strictly earlier than the edit
can advance it beyond the original send. A later personal placement takes
precedence. Bring back leaves the request used for that dossier across both
actions, even if the requester edits it again.
Personal Archive, Bring back and Trash keep their existing commands.

When the first Archive page is conclusively empty, the same response can
also prove Trash empty. The probe seeks up to nine of this reader's Trash
acts in the topic through the existing recent Trash index, without reading
message words or traversing dossiers. With eight or fewer positive acts,
superseded and unsent acts do not prevent proving emptiness.

The unfiltered front page counts the reader’s trashed roots in the same
query as Done and Archived. Opening Trash reads its first page on demand.
A committed move updates its count immediately.
A changed `stack.trash` receipt includes `trash_commit_seq`, the commit of
the original move, also on replay. The shelf adds only moves newer than
the front page’s `commit_seq`. A refresh can therefore arrive before or
after the receipt without counting a move twice.
Restoring the last dossier closes Trash and moves focus to Done, Archived
or the Dossiers heading, in that order. Undo brings back the folded button.
