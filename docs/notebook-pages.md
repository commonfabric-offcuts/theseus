# Notebook pages and what changed since you read them

An outcome's Notebook pages appear on its own page and in its Conversation's
Knowledge tab. On the outcome page, look beside Topics on wide screens or
open the Notebook tab on narrower screens. An ordinary topic's Knowledge
tab shows only that topic's Notebook pages.

A page icon shows Cards or Text according to the last view used for that
page in this browser, per instance and person. New and never-opened pages
default to Text. A link that specifies a view or a particular card takes
precedence.
This preference changes no page revision or Draft mark. A page someone has read
and that has been revised since is marked changed for them, the way a topic
with unread messages carries a count, until they open it again, and opening
it then shows what changed since the revision they last read.

## Core

Core keeps, for each person and each Notebook page, the last revision they
read (`memory_reads`, schema version 20). No row means they have not read
it. The revision only grows: reading an older revision, or the same one
again, leaves it where it is, so a late or repeated request never makes a
page look changed again.

- Command `memory.read`: target `{item_id}`, args `{revision}`, expected
  `{authority}` only. The revision must be an exact, existing revision of a
  page the reader can read (`FORBIDDEN` otherwise; a malformed one is
  `INVALID_ARGUMENT`). Result: `{item_id, previous_revision,
  read_revision, current_revision, changed}`. A read that moves the
  revision forward adds the change `memory_read` to the reader's own
  (`actor`) changes; one that moves nothing tells nobody. The CLI's
  `note read` sends it for the revision it prints
  ([agent-cli.md](agent-cli.md#notebook-pages)).
- Who writes: a topic's pages are its active participants' to create and
  revise, and its owner's (who started it) and its outcome's owner's, taking
  part in it or not; an outcome's are its team's, the owner among them,
  people and agents alike. Each revision is kept with its author, so an edit
  never loses what was there; the Reader shows any revision and what changed.
  Anyone else, including someone on the team who does not take part in the
  topic, is refused (`FORBIDDEN`) and nothing is written, as is everyone once
  the outcome is reached (`OUTCOME_REACHED`). The rule is one query in Core
  (`aim_next/memory.py`, `WRITERS`).
- Core answers the rule as `reader_may_write`, on `memory_items` (for the
  Notebook: whether the reader may start a page) and on a page from
  `memory_current` or `source` (whether they may revise it). It is true
  exactly when Core would take that write from them now, so a page shows its
  pencil, Edit page and its writing controls only to someone Core lets write,
  and never guesses.
- Writing a revision (`memory.create`, `memory.revise`) reads it for its
  writer, so a person's own edit never marks a page changed for them. The
  write is its own change; it adds no `memory_read` change.
- View `memory_current`: args `{item_id}`, a page as it stands, in the
  `source` view's shape, its `source_ref` naming the current revision; the
  same rule for who may read it (`FORBIDDEN` otherwise). A `source_ref`
  without a revision still reads nothing, so a page is read at its latest
  only when that is asked for by name. Its `relevant_versions.notebook`
  names the version of the owning Notebook in the same read. A topic opening
  can reuse those words when it confirms the same owner and Notebook version.
  The opening's `commit_seq` names that snapshot. If the browser hears a newer
  content commit before the first draw, it checks the current page again.
- View `memory_items`: each item carries `read_revision`, the viewer's own,
  `0` when they have not read it. A page is changed for the viewer when
  `0 < read_revision < revision`. A page never read is not marked: the light
  is for what changed under someone, not for everything they have not read.

### Selected pages

The right rail reads `memory_selection` when a selected page's menu opens.
The view takes `{topic_id, item_ids}` and returns the named pages' revisions,
the reader's star revisions and whether they may delete each page. Deleted,
moved and unreadable pages appear in `unavailable`. The view reads up to 100
distinct pages from the named topic's Notebook.

`memory.batch` takes target `{topic_id}` and
args `{act, value, targets: [{item_id, revision}]}`. For `memory.star`, each
target's revision is the reader's star revision and value is the desired
mark. For `memory.delete`, each revision is a page revision and value is
true. The client sends exactly the permitted deletion targets it offered in
the menu. Core checks every target before writing. It refuses the entire set
if a target leaves the Notebook, becomes unreadable or ineligible, or has a
newer revision. After its permission check, a page already deleted counts
as unchanged for Delete. Star refuses deleted pages.

`memory.batch_undo` takes `{topic_id, operation_id}` and empty args. It
restores only the changes from that reader's committed batch. A changed
target must still match its recorded resulting revision and permissions.
The forward and inverse commands use the regular operation receipt and
the same authority expectation as other batch acts.

Command-Z from a selected Notebook row uses the feed's Undo when its next
entry is a Notebook batch. With an unrelated feed entry pending, the key
continues to the ordinary Notebook Undo handler.

## On the outcome page

Select a page title in the outcome's Notebook to open it. The list starts
with up to 20 pages. A count of **20+** means there are more. Choose
**More pages** to load up to 20 more at a time. When the button disappears,
keyboard focus moves from it to the first new page. If you can write in
the Notebook, **+ New page** is available even when the list is empty.

## On the right rail

The side rail's outline lists outcomes and topics and leaves out Notebook
pages (item 464). Knowledge uses the [right rail's space](rails.md#the-right-rail).
On an ordinary topic it lists that topic's pages. On the Conversation it
lists the outcome's Notebook pages. Files come from the current topic,
including the Conversation. Links include addresses shared in that topic
and links saved for the outcome.

In **Knowledge**, look under **Notes, files and links**. The list initially
shows up to 8 items at 760 px or narrower and 14 on wider screens.
Pages, files and links count toward the same limit.
Choose **Show all** to expand the list or **Show fewer** to
collapse it.

Press a page tile once to preview it. To open the page, choose **Open page ›**
at the bottom of the preview or **Open in window** in its header. Choose
**Fold** to close the preview.

A Notebook page shown in the Reader on a topic's page that the topic's own
changes do not cover (an outcome's page, or a page of the topic's not loaded)
is read where it stands after every commit (`memory_current`), so the Reader
offers a revision made since (Open revision N).

## The changed light

A page the reader read before and that was revised since wears the number
of its new revisions on the right rail and on the outcome's page, in the same badge a topic's unread
count wears, and screen readers hear ", changed since you read it, N new
revisions". A page never read, or read as it stands, wears nothing.

Showing a page, in the composer over the feed or in the Reader, reads it once
the person can see it, as a message counts as read only then: the page sends
`memory.read` with the exact revision shown while the tab is visible and
focused. One shown in the background, such as a Reader restored on load, is
read when the tab comes forward, if it still shows; a page that cannot be
shown is not read. A revision that reaches a page while it shows in the
composer (a commit elsewhere, taken in as the page is read again) is read
the same way, so watching an agent revise a page leaves no light on it; the
person's own revisions are read already, and send nothing. The commit
reaches every open page through the live feed, whose next reload draws the
row without its light; a page without the feed reloads after the read is
recorded. A read Core did not record is said where the page shows, and the
page keeps its light until it is opened again.

## A topic's own Notebook

A topic's own Notebook, in the topic beside its messages, wears the same
light on each page's card, with the same words for screen readers. A
revision reaches the card through the topic's own changes. A read is the
reader's own change, not the topic's, so after every commit the live feed
names the page reads the reader's read state of the loaded pages again
(`memory_items` from the start of the Notebook through the last page
loaded, never past it); a page read here or on another device loses its
light. An answer older than the one shown, at the same revision, never
relights a page read since. As with the person's marks, a topic they can
no longer read is not read again, so its refusal never fills the page's
status at each commit, and while the runtime has changed the read waits,
owed, until the saved writing is reviewed.

## What changed

When the read answers a `previous_revision` older than the revision shown,
the page reads that revision (`source` with its exact `revision`) and shows,
above the page, "What changed since you read revision N", in the composer
above the cards (`web/notebook-sheet.mjs`) and in the Reader above the page's
words: the page's
words with what was added marked and what was removed struck through
(screen readers hear "[added: …]" and "[removed: …]"), and a count of
additions and removals. Long unchanged stretches keep about a line of
context on each side of a change, with a gap for the rest, so the changes
read in place; the whole page as it now stands is below. The panel is a
disclosure, open at first; in the Reader it scrolls on its own so a phone
keeps room for the page, and in the composer it scrolls with the cards, whose
bar stays at the top. The page remembers what each revision it showed was
compared with, so showing that revision again, once Core has it read, shows
the same changes, as long as it is still the latest revision the person has
read; once they have read a later one, here or elsewhere, it shows none. A
page shown next carries none of them.

`web/page-changes.mjs` compares lines, then the words of the lines that
changed, each by a shortest edit script. Past what both sides share at the
start and the end, a change that only adds or only removes is written out
whatever its length, since that is linear work. Otherwise a script longer
than 2,000 edits is not worked out: a stretch of changed lines among lines that stand is shown
removed and added whole, and a page whose lines differ that much, or whose
every line is one such stretch, says only "This page changed in too many
places since then to mark them here", which holds however much of it
changed, above the whole page as it now stands. A revision
that changed only the title or attachments says so. A Reader that has moved
to another source by the time the earlier revision arrives is left alone.

## On the outcome's own page

An outcome's page lists its topics in the page itself rather than a rail, so
its Notebook pages are listed right after them, under the heading Outcome
Notebook (named for the outcome, so it is not taken for a topic's own), as cards like
the topics', with the same light. A row opens its page in the composer over
this page, as anywhere ([decks.md](decks.md#where-it-opens)), and ✕ gives the
focus back to the row. A link to a page at a revision opens it in place below
the list (`web/page-here.mjs`), with its title, its revision (named a draft
while the revision is one), what changed since the person last read it, and
its words (a card's image line showing its image, docs/decks.md "Images in a
card"), and, to someone who may write the page, Edit page; opening it reads
it as the Reader does. One page shows at a time; one opened while another is still
opening replaces it, and Close gives the focus back to its row. The list is
read again with the topics after every commit.

## A page's link

Each page has a link, latest or at a revision
([links.md](links.md#a-notebook-pages-link)). The latest opens the page in the
composer over its topic's page or its outcome's; one at a revision opens it in
the Reader on its topic's page or in place on its outcome's page, and the
Reader's ⋯ copies both and offers, to someone who may write the page, Edit page, which opens it as it stands in
the composer.

## Checks

Core: `tests/test_memory_reads.py` and the 19→20 step in
`tests/test_migrations.py`. Page: `tests/ui_outcome_references.test.mjs`,
`ui_page_reads`, `ui_page_changes`, `ui_page_here`, `ui_reader_changes`,
`ui_topic_notebook_light` and the wiring cases in `ui_inline_wiring_topics` and
`ui_inline_wiring_session`.

The `notebook` mode of `tests/reader_persistence_native.mjs` runs
`tests/notebook_pages_native.mjs`. It checks that the changed light comes on
live and clears on opening, that changes appear only on the relevant page,
and that text has enough contrast at 390 px in light and dark modes.

On the outcome page, the same suite checks the first 20 pages with
**More pages**, the full list and the empty Notebook. It selects **+ New page**
and checks that the title field fits. It covers 320, 375, 390 and laptop
widths in light and dark modes. In Knowledge,
`tests/knowledge_shelf_1503_native.mjs` checks the shared list limits,
expansion and page previews.

The Notebook suite also opens links from the address bar and messages.
It checks the current page in the composer, a revision in the Reader and
in place, and the Reader's ⋯ menu for copying both links and editing the
page. `tests/notebook_sheet_native.mjs` covers the
[composer](decks.md#where-it-opens).

Who writes and a draft page: `tests/test_memory_write_rule.py`,
`tests/test_memory_drafts.py`, `tests/test_memory_team_edit.py` and the 37→38
step in `tests/test_migrations.py`; on the page, `ui_notebook_writing` (the mark
saved and merged, a reader who may not write writing nothing, and each read
of the page, Discard my writing among them, saying whether they may),
`ui_outcome_references` (the pencil) and `ui_topic_navigation` (the listing's
mark); in Chrome and WebKit, laptop and phone, the cases "the pencil and writing
show only to someone Core lets write", "a writer marks a page a draft" and "a
draft page in a reached outcome reads as a draft" (the Draft mark without its
toggle, To read, an image without Remove, and in place no Edit page) in
`tests/notebook_pages_native.mjs`; the side rail holding no Notebook on any
page, and the outline's keys stepping from an outcome's last row to the next
outcome, in the `rail` mode's `tests/outcome_rail_native.mjs`; and the composer's head standing clear at
every width from 320 to 1024 in `tests/notebook_sheet_native.mjs`.

## A draft page

A person who writes a page can mark it a draft, while it is not ready for
agents to act on (item 391). The mark is a revision of its own, written by
`memory.create` or `memory.revise` with `draft: true`, and cleared by another
with `draft: false`; a revision that leaves `draft` out keeps the mark as it
was. Each revision records whether it was marked (`memory_revisions.draft`,
schema version 39), and the page is a draft while its latest revision is.

While a page is a draft, Core gives an agent its title and that it is a
draft, never its words: `memory_items` lists it with `draft: true`,
`withheld: true` and an empty body, and `memory_current` and `source`, at any
revision of it (a link to the page is read this way), give it with an empty
body and no attachments or references. Its words are no quote's source for
an agent (`INVALID_QUOTE`), and its attachments do not open for one through
it (`FORBIDDEN`). Only a person sets or clears the mark, and no agent revises
a draft page (`FORBIDDEN`; `reader_may_write` is false for an agent there).
People read and write it as ever: its revisions, Undo and what changed since
are unchanged. Clearing the mark gives agents the words again, every
revision of them.

On the page the mark is the word Draft beside Text and Cards, in the
composer's head and on the full page: a toggle (its state `aria-pressed`) for
someone who may write the page, dashed while the page is a draft, and for
someone who reads it a dashed Draft that shows only while it is one. Its
tooltip says agents do not read the page until the mark is cleared. Marking
or clearing it is an act the cards' Undo takes back; in the Text view the
toggle itself does. A draft page's cards offer no speech bubble to ask an
agent about them; a reply stack a card already has still opens. Wherever the
page is listed, its title wears a small dashed "draft", and the Reader, and
the page opened in place on its outcome's page, name its revision
`Notebook · revision N · draft`.

## Start a page (296)

**+ New page** in the Notebook heading opens an unmade page in the shared
floating frame on desktop and full screen on touch (item 711). A writer can
use it even when that Notebook is empty. Its header holds the page title and
the first card is ready to type. Return from the title, Escape or ⌘Return
from the card, or Done on touch creates the page and focuses its Text editor.
When the title is empty, the first line supplies the title. An empty draft closes without
creating a page. Closing a draft with words offers Keep editing and Discard.
A created page appears at the top of the Notebook during that visit.

Starting a page from the composer's Note option brings its words into the
same draft. Command-Return in Note saves a new page directly and focuses its
Text editor. With an existing page selected, Command-Return adds a card and
opens it in Cards. The composer keeps its saved words and attachments until
Core confirms the new page. A closed tab leaves that composer draft available.

Core still creates through `memory.create` at revision zero in the writer's
confirmed Notebook. A create with an uncertain result keeps the exact
request and page identity in the tab for retry, including its title and
first card. A confirmed refusal keeps the writing and permits a new attempt.

`?cards=ID&write=new` focuses the current view's editor when the page is
empty. A link to a specific card opens it in Cards. This creates a Notebook page; it adds no Cards mode to message
drafts. The shared Notebook Text/Cards editor is the separate item 302.

## Star, Rename and Delete (792)

The Text/Cards editor's ⋯ offers personal Star/Unstar, inline Rename using
`memory.revise`, and Delete to the page's creator or outcome owner when Core
permits it. Delete asks once and appends a retained deletion revision. Undo
restores it with another revision. A deleted page leaves listings and the
reader's starred outline, while its immutable history, personal stars and
private writing remain. Exact old source/attachment links report deletion
until restored. See [Notebook Cards](decks.md) for menu behavior.

## Personal tags in a topic Notebook

A person who can read a topic Notebook can set or clear their own page tags.
Use **Tags…** in a page row's menu or press Alt+T with the row focused.
The row shows up to two names beneath its first words, then the number of
additional tags. The picker shows every applied name and supports selecting
several without opening the page.
Send `stack.tag` with `target: {page_id, topic_id}`, `args: {name, applied}`
and the expected `tag_revision`. Revision zero means no previous assignment
for that name. To read a previously cleared revision, use `dossier_tag_names`
with `workspace_id`, `topic_id`, `page_id` and the name as `prefix`.

The existing `memory_items` read carries each person's `tags` on topic pages.
Each mark has its normalized `key`, display `name` and `tag_revision`.
Core emits the actor-scoped `memory_tags` change keyed by topic. The Things
rail already refreshes its current reads on Live commits. Agents receive no
marks or tag revisions.

Deleting a page rests its tags. Restoring it wakes tags for readers who can
still open it. Tags are personal, so a copy has no inherited assignments.
Undoing the copy rests any tags added to the copy after it was made.

A page moved to another topic in the same outcome carries its tags to that
topic. Each tag is visible only while its reader can open the destination
Notebook. Moving to an outcome Notebook or to a different outcome rests the
original assignments in their own outcome. Returning to an eligible topic
there wakes them. Move Undo uses the same rules at the restored location.
