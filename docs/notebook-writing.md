# One Notebook page, Text and Cards (302)

Text and Cards are two views of the same Notebook body, in one writing place.
Changing the view writes no revision and does not convert or normalize the
words. Existing Cards links still open Cards. The page's writing controls
offer both views; a new page starts ready to write.

The writing place stands in two places with the same writing and saving: the
composer over the feed, where a page opens from the outline, the topic's
Notebook, the right rail, the outcome's page, a link or Edit page (item 396,
[decks.md](decks.md#where-it-opens)), and the full page at `?cards=ITEM`. The
composer's close keeps the page and its unfinished writing for its next
opening; a page closed there goes on saving what is not yet confirmed but is
not read again until it opens.

New and never-opened pages open in Text. A page in Cards uses the laptop
card editor on phones too (item 652, [decks.md](decks.md#card-editor-on-phones-item-652)).

Pages and notes show formatted words while you edit in either view. Select
words to use the message editor’s bold, italic, link and inline code tools.
Lists, checklists, quotes, Undo and Redo work in the same toolbar. Done or
Command-Return finishes editing. With words selected in a card, Command-Return
still moves that selection into a new card below. The Done button keeps the
selection in the current card. Switching views keeps the words.

Escape or Cancel restores the body from the start of this edit. If an
autosave has already landed, restoring it creates a revision with the same
revision checks. An unresolved conflict keeps both versions for an explicit
choice. If another writer links or colors a card while Text is open,
Undo, Redo and Cancel keep those newer details. If the card cannot be
matched safely, both versions stay available for review.
Closing the sheet or switching views keeps unfinished writing.

Both views save while writing, including an unfinished card. Each confirmed
save is a normal `memory.revise` revision, immediately readable by agents.
The saving sign distinguishes a device copy, an in-flight save, a confirmed
revision, and writing that needs attention. The existing writing keys,
including Option-arrow line moves, remain available. Images and `#img` use
the page's topic (or its outcome's Conversation) and become page attachments;
one pasted, dropped or picked into a card being written is also named in that
card, which shows it ([decks.md](decks.md#images-in-a-card)).
There is no Cards view of a message draft.

A reload with a pending choice draws the retained writing in both views before
accepting input; an edit without that displayed snapshot is refused. Card
gestures replay their acts on the latest deck, retaining card identity. Remote
card rewrites follow the card through moves and insertions, and a same-card
conflict still keeps both versions. Discard removes the paused-writing status.

An edit carries the revision and content its visible surface was computed
from. The writer applies it against that snapshot, not whichever revision
arrived most recently: a stale Cards edit merges disjoint card changes, while
overlapping Cards or Text edits keep both versions for a choice. Slow device
writes, redraws and revision-conflict reloads cannot remove this fence. Words
already in a box when a read of the page is taken in, between one of a key's
input listeners and the next, go to the writer before the page is drawn again,
so the card being written keeps them and is saved once.
Changed/settled compares content fields, never object key order. Merging
preserves untouched card bytes and separators. A permission refusal pauses
writing only for the current opening; Try again rechecks access, Discard my
writing takes the saved page, and reload retries once with a fresh request.
An authority refusal requires reopening under the current instance binding.

Before sending, the browser retains the complete request and current writing
in a scoped device journal. A retry uses that exact request, including title,
attachments, references, expected revision, authority and operation identity.
A late confirmation advances the saved revision but cannot replace words
typed since. Reloading resumes an uncertain request before starting another.
One tab at a time owns this page's device journal; another tab may read it.
Separate devices use Core's existing revision comparison.

Cards merge changes to different cards while the current box stays open; the
person can keep writing while an agent changes another card. Changes to the
same card on both sides, or overlapping Text changes, retain both versions for
an explicit choice. Focusing an unchanged field never creates a conflict or
allows stale words to overwrite a newer revision. Choosing the saved version
ends card writing and its image picker cleanly.

The writer checks a lost reply beside the writing, without adding a notice
above the Outcomes list. **Check again** reads the original operation. If
Core has no record of that operation, **Try again** sends the exact retained
request. Reopening a journal first checks the receipt. Only an exact
“not recorded” answer for this instance and operation permits one automatic
retry of an intact save with the same page, authority and revision. The
writer commits the attempted operation ID to the journal before sending.
If that write fails, nothing is sent. The retry makes one network attempt,
even if Core is busy or the connection drops. Further reloads can check the
receipt but leave an absent save for **Try again**. During the check and retry,
Cards and Text show the latest local writing, including edits made after the
original save started. Editing resumes after recovery. A busy answer stays
with that operation across a reload until the next explicit attempt. A lost
reply alone never counts as a busy answer. A refusal or a conflict
also requires the writer’s attention, even if a later read can merge the
words without a conflict. Closing the sheet keeps the journal and removes the
visible recovery controls with the page. Refreshing or closing may check
the receipt without retrying a failed save. Leaving a title unchanged or
finishing an edit without changing the words cannot retry it either.

If Core confirms the save is absent and only the authority epoch changed
after a restore, the writer retires the old request and keeps the latest
local words. Further edits and reloads leave those words on the device.
**Try again** reads the restored page and uses a fresh operation ID, its
current revision and the new epoch. After another restore the writer
reads that copy afresh, even if the kept words matched the previous
backup. A subsequent conflicting edit still
needs the writer’s choice. An uncertain receipt or damaged request stays
on **Check again**.

In the Note composer, **Retry adding card** can check and retry its own
missing save even when the Notebook sheet is closed. If opening the
destination already tried that save, the same click cannot send it again.
A new refusal or failure waits for another click. If Core refused the
save, the journal keeps its operation ID with the reason. After closing
the destination window, the same Note can make a fresh attempt. A different
Note or an older journal without that ID needs the page’s **Try again**.
An unresolved local conflict waits for that receipt before offering the
latest saved version. A receipt that belongs to another operation or fails
to identify this revision leaves the save unconfirmed.

A definite rejected save drops its request, whether Core recorded the refusal
or not, and retains the writing. Only an uncertain transport/receipt or a
retryable response retains the exact request. Permission and authority refusals
make writing read-only. Storage failure prevents claiming a device copy or
discarding in-memory writing. Confirmed pages have no recovery record. Pending
image bytes are immutable, stored once separately from the changing journal;
confirmation removes their local copy. A browser back-forward-cache return
reloads before writing resumes, reacquiring the journal's ownership.

No Core command, schema, actor or Notebook ownership rule changes. Revisions
remain immutable; the device journal only retains unconfirmed work.
