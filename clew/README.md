# Clew entry on the isolated branch

Open `/clew/?topic=trail` on the disposable fixture. Select a topic on the page to switch without reloading.
The server loads `clew/public/` into its own immutable snapshot beside `web/`.
Only the two document addresses `/clew` and `/clew/` select that page. Its
scripts and styles use `/b/<Clew stamp>/`. The default entry and `/api/build`
keep the original page’s stamp. Both listeners use the same session checks and
cache rules as the default entry.

Messages, Reader, covers and pins open Notebook pages, wikis, images and
other full-app destinations in a new tab. Pasting their address under
`/clew/` replaces that entry with the full app before Clew opens a topic.
The query keeps the selected revision. Ordinary topic, message and thread
links stay in Clew.

## Build

Use the pinned Rollup installation from the repository root.

```sh
npm ci --prefix tools/web-bundle --ignore-scripts --no-audit --no-fund
node clew/bundle.mjs
node clew/bundle.mjs --check
```

Edit `clew/src/` for JavaScript and commit the generated files in
`clew/public/` with the change. Import shared source modules directly from
`../../web/` at build time. Put new files, styles and any adaptations under
`clew/`. Adding modules to `web/` can invalidate the original startup archive.

The bundle check covers both entries and `emoji-picker-data.mjs`. The
catalog loads separately when you open the reaction picker.

## Topic Search on phones

Feed, Settings, Knowledge, Team and Pinned put Search between Topics and
Threads. Each opens the same Search sheet on demand. Closing the sheet returns
focus to its opener, or restores the active editor and its selection, without
changing the page or its scroll position. The Pinned gallery stays open
under the sheet until the reader follows a result through the usual topic
navigation. On desktop, the existing Search button and shortcut still apply.

## Reader

The page owns a session and one cancellable visit. The session follows the
shared commit feed. Each visit reads a confirmed sparse opening, uses the
bounded message model, and can fetch one linked message by ID. A new content
commit during a read queues one further pass. After the opening, follow the
topic and reader checkpoints together through the shared changes view. A
post elsewhere advances both cursors without reopening the topic. A local
reply, whisper, edit to a displayed message or a request to resync requires
a new opening. Reader changes retire the live
connection, visible records and journal. A switch retires the visit.

Once a topic or list is visible, its refresh reads share one retry schedule
per tab. When the server is busy, the last confirmed content stays in place.
After 30 seconds of refusals the usual warning appears. Retry wakes the
pending read. An automatic or manual refresh clears the warning even if
the commit has not changed. A topic switch retires only the topic read
when the outcome stays the same. Leaving the outcome retires its list too.
First openings and session reconnection keep their separate failure handling.

The code-copy formatter imports two navigation hooks. Rollup resolves just
that import to `src/format-visit.mjs` so the original router and build watcher
stay out of Clew. All imported Web sources stay unchanged. The build refuses
either original entry module and the original router.

`src/cards.mjs` owns one keyed article per message. Local calendar changes
refresh the day dividers. A new arrival leaves other messages’ links and
formatted text in place. The time links open that message in Clew.
`public/messages.css` places the time in the desktop gutter or in the
phone byline and uses the shared column insets and palette.

`src/words.mjs` renders shared passages, with copy controls for code and
horizontal scrolling inside wide tables and blocks. Only picture attachments
on that message are eligible for inline reads. Each row owns its verified
object URLs until revision, removal, eviction or departure. Read more asks
for one complete source at the displayed revision.

Click or tap a picture, or focus it and press Return, to open the viewer
in the thread or Reader. Left and right arrows or a swipe move through
pictures in the loaded messages. Click to zoom at the pointer and click
again to fit. On touch screens, pinch or double-tap to zoom. The + and
− keys adjust zoom, 0 fits the image and 1 uses its screen size. Escape,
Close or a click on the dark surround returns focus to the original picture.
The desktop pop-out opens the existing image page with the message and
attachment IDs. That page verifies access again.

## Visible messages

After paint, observe only the mounted cards in this visit. A focused, visible
document can report a card once half of it or the viewport midpoint is
visible and the reader can see its text. Skip collapsed messages, incomplete
previews, unavailable content and the reader’s own posts. Report only
consecutive sequences in the displayed thread with the revisions shown.
Recheck the sighting before each send. If the reader scrolls while a
receipt is pending, check the affected rows again and report only the
ones still visible. A refused read waits for a fresh sighting. A confirmed
read refreshes topic counts while the current thread keeps its original
New separator until the next visit. Its count grows as pages fill in and
new messages arrive.

Run `node clew/check-reading.mjs "$TMPDIR"` with the browser settings below.
It starts a temporary loopback board in each engine, simulates tab visibility,
fold attributes and a refused command, then checks unread rows through Core.
It also checks that a burst of 36 replies recovers quietly after four busy
responses, a different error offers Retry immediately, and 120 replies
recover through Retry after 30 seconds. Set `CLEW_PICTURES` to a directory
to save all three widths.

### Files and edits on messages

The thread, Reader, For you and message pins start with the finished text.
Edited shows the comparison when Core supplies one to this reader. A file
row uses the shared opener. PDFs post directly to the inline preview in a
new tab. Other files use the download page. Pictures keep their own viewer.

For you reuses the thread's matching records. Only visible rows in the
open panel can request missing details. At most two are active, with twelve requests
and thirty-two IDs in a rolling minute. Unchanged details stay mounted
while the panel refreshes. Failed or stale results leave the original
message link in place. Hiding the panel cancels its outstanding reads.

Run `node clew/check-message-actions.mjs "$FIXTURE" "$SCRATCH"` with the
browser settings below. The test uses the real PDF endpoint, supplies
other optional message fields on a disposable board and checks taps and
draft retention. After an Ask is answered, remove and restore a ZIP without
changing the revision. Check a full message and a long preview with a
pending Reader reply, then repeat while editing. The receipt, full text
and reply must survive, and removed files must stay unavailable on Escape.
Set `CLEW_CAPTURE_DIR` to an existing folder for previews.
Playwright WebKit can hand even an inline PDF to its download handler.
Verify the native print view separately in Safari.

`python3 -IB clew/check-message-fields.py` derives the top-level message,
cover and question fields from Core. A new key requires a Clew consumer
or a documented reason to omit it. The regular Clew Node tests include
this check. Review new projection helpers alongside their callers.

## For you

The drawer loads the open outcome first, then walks the global waiting
pages in the background of the open card. It shows one row per waiting
thread. The open outcome comes first, then the other outcomes in sidebar
order. Within each outcome the oldest item comes first. Press a line or
use Return to open it. The previous reply stays available when you return
to its line. Completed rows stay until the drawer closes.

The header and sidebar count Asks and Ready items. New messages and
Coming up appear below the waiting list. Only Show older messages fetches
another page of older deliveries. If a read fails, Retry keeps the cards
that already loaded. A changed total or duplicate thread causes one fresh
walk before the drawer publishes the global result.

Run `node clew/check-for-you.mjs "$FIXTURE" "$SCRATCH"` for reader actions
and `node clew/check-for-you-groups.mjs "$FIXTURE" "$SCRATCH"` for paging,
counts, focus, drafts, two Asks in one thread, compact dates and a repeat
press over a link or answer. Set `CLEW_PICTURES` to
an existing directory to save the phone and desktop states.

## Outcomes, topics and folders

A folder opens or closes immediately. Opening a missing level or pressing
More topics reads that page in the foreground. The row says Loading… until
the page arrives. A failure offers Retry. Each press can finish independently.
If a background check was interrupted or an arrival came in during a press,
one follow-up resumes from both saved cursors with the original deadline.

Run `node clew/check-folder-refresh.mjs "$FIXTURE" "$SCRATCH"` to exercise
these controls during ten seconds of background refusals. Set
`CLEW_CAPTURE_DIR` to save the loading rows at 390 and 1280 pixels.

**New** in the Topics column opens an inline name field for the displayed outcome.
Return or Create starts a topic using a title-only private opening, or creates
a top-level folder. Escape returns focus to New. Only a confirmed topic goes
through the normal draft handoff and opens the New thread writer. A missing
receipt retains the exact request in this tab for Retry, scoped to that
outcome. The command module loads only on submission.

Run `node clew/check-new-topic.mjs "$FIXTURE" "$SCRATCH"` with the disposable
fixture and browser settings below. The check covers 1440, 1200, 1199 and 390
pixels in each browser, including a refused folder name and a lost topic
confirmation. Set `CLEW_PICTURES` to save the views.

An outcome circle switches the list beside it. The outcome name opens its
conversation. The current thread and draft stay in place until a link opens
another visit. With a topic selected, list reads begin after the first card
paints. A visit without a topic starts with the first outcome in saved order.

`src/topic-list.mjs` loads up to 30 topics per level, following the same
mixed topic and folder ranks and tab disclosure choices as the main page.
Next is a saved folder. Opening People loads the directory. A truncated
folder tree falls back to the flat topic list so every topic stays reachable.
The session can retain four outcomes. A return checks both workspace and
reader changes before displaying cached rows. Membership and saved order
changes can reload affected pages. Counts update from projections. A reorder
waits for the pointer to leave. The list never reads message history to count
arrivals.

Selecting a topic keeps its name in line with its neighbors. On desktop
the connector stops 9 px before the name. Each folder level steps in 14 px
up to four steps, leaving room for names at deeper levels. Long names yield
space to the Ask tag or unread count. The outcome check covers these
positions and phone taps through eight levels of nesting.

After the draft guard succeeds, `outline.select()` highlights the pressed
link and sets the title before the opening answers. The reader owns the
opening receipt. Keep topic links in `#outline`, person and conversation
links, and thread links in `#threads`, `#topic-list`, `#next-for-you` and `#all-threads` on that same path.

## Who has each thread

Clew reads [ownership](../docs/topic-reading.md#who-has-the-thread) with the
existing dossier pages. Active rows retain saved order within In your hands,
In their hands, Answered and Other threads. The last group includes threads
where the reader has never written. A missing or inconsistent ownership
record restores the calendar list for the entire page. Empty groups have
no heading. A mouse over a row or keyboard navigation holds the row
in place. A tap and the selection restored on opening do not. The words
and marks update in place. Arrivals appear under Additional threads until
the reader moves away. The plain topic page appends arrivals after its
own saved rows without a heading. A switch to or from calendar headings waits for
the same release. Counts update immediately, but new preview lines wait.
A cleared preview leaves its space until then. During a refill, matching
rows take the new opening’s ownership immediately. Other loaded rows
keep their last confirmed places and labels while the page loads. If
the refill fails, they keep only their links under Additional threads
until a successful read, including during Retry.

While an Open page remains unread, a missing row can have moved
to the next page. A hover or keyboard hold keeps its place and link,
clearing its old holder, Ask, unread count and preview. A successful
last page removes filed rows even during a hold. Leaving the row restores
the most recent page order without an extra read.

A delivery shows Sent. A real pickup adds the first agent’s mark and
name, and a line on the matching message by this reader. A timed read
can confirm pickup or a quiet return without a topic change. Hidden tabs
defer these checks until the reader returns. If the read fails, Retry or
the next check still confirms the opening. Core decides whether an agent
is still active. Next for you advances through
the loaded reader-owned threads in saved order, wrapping past the end
and excluding the current thread. More extends the same list.

The **Threads** button opens the full list over the reader.
The phone also accepts a left swipe. Back or Escape restores the thread,
reading position and draft. This view has a same-address history entry.
The compact rail uses the opening data. The full list and the code to
read additional pages load on the first request for the list, More threads
or a past group. Back stays available during that load. Only unread rows
in the full list get a preview of the latest message.
A plus on the unread count means the visible messages give a lower bound.

The reader's sparse opening supplies the first page and group totals.
More threads follows the dossier cursor independently of message history.
Done, Archived and Trash expand in the desktop column or below the active groups on
the phone. Opening a group requests its rows, then resolves missing dates
from the visible root messages. These dates describe the original post.

Double-click a desktop thread title or choose Rename in its menu to edit the
title in place. The field wraps up to four lines. Return saves a nonempty
title and Escape cancels. On phones, use the menu and the Save or Cancel
buttons. If the title changes elsewhere, the editor shows the current title
alongside the typed words and offers Save mine. If the current title cannot
be read, Check again retries the read and keeps the typed words. A confirmed
save updates the heading immediately. Editing from the held title returns
to the same reading position when the editor closes.

## Closing a thread

The chevron, Close and Command-Right leave the thread in its list and return
to the topic. The browser remembers that no thread is selected across
refreshes, arrivals and Back. A message link always opens its own thread.
When the opening reports threads closed with Keep on the original page,
Clew reads the inclusive active list with `topic_open_dossiers`.

Shift-Command-Right marks a thread done. Control-Command-Right archives it.
Only a matching committed receipt closes the selected thread. Undo lasts
eight seconds and checks the revision before returning to the reading
position. A change to another thread leaves this one open. A popup returns
its filing notice to the opener. Repeating the shortcut on a filed thread
offers Reopen or Bring back without sending another filing command.

When filing removes a focused row, the next shortcut acts on the following
row, then the previous row if needed, then focus moves to New thread.
Rows loaded by More may have only preview data. Before filing, Clew reads
the missing root once with `topic_messages` and checks the receipt against
the row's observed sequence.

With no active threads the page offers New thread and ten rows each of
Done and Archived, with More for each list. All three lists follow the rail’s
saved order within each group. An older page can add threads to any group
without changing the order of the threads already shown.
Only the calendar fallback shows activity times on active rows. Done and Archived
give the title the full row unless the thread is open in another window.
Run `check-topic-page.mjs`
with the same fixture and scratch arguments as `check-outcomes.mjs`.
Set `CLEW_PICTURES` to capture the three topic states at each width.

## Reply

Open a message with `/clew/?topic=orchard&message=<id>`. Otherwise the
field resumes a draft in the open thread or addresses its newest public
message. A thread with no public message is read-only. Choosing New thread in an empty topic opens its topic draft. Tap the compact field
to expand it. Text wraps and grows from two lines, including restored text.
Enter inserts a line break and Command-Enter sends. Paste images or pick files.
Pictures appear above their names while uploading and when a draft reopens.
Each selection has its own preview and Remove button, even for identical names.
Send or Command-Enter while pictures upload queues one send in the open
writer, even for a picture alone. Edits, changes to recipients or pictures,
and leaving the writer cancel it. An interrupted upload is checked when the
draft reopens. Try again continues an unconfirmed upload only after checking
the original operation. Reopening or retrying never sends the message.
Close or Escape keeps the draft. Check send looks up an interrupted submission.

If this browser cannot open its draft store, the box shows a notice and
Retry. Reading, folding, switching topics and choosing an Ask option still
work. Answer in your own words takes you to Retry for that Ask. Retry opens
the same reply or new thread without reloading. A different error opening
the editor keeps its own explanation.

## Starting a thread

New beside Threads opens the topic draft and focuses the field. Command-N
or Option-D/M does the same even while writing a reply when the browser
delivers the shortcut. Other fields and input methods keep their keys.
Close or Escape keeps the draft and returns to the previous
reply. While sending, the field and pictures belong to the pending submission.
Check send reconciles that operation after an interrupted request. Only a
committed receipt opens the thread. Back returns to the previous reply target.

## For you

Show more keeps its place while loading. Live count changes wait for the
page and trigger one quiet refresh of the pages already fetched. When new
Asks arrive above the reading position, the refresh follows the fresh
cursor to recheck displaced rows. It allows for growth in the Ask count and
stops after three extra pages without overlap, so a withdrawn row cannot
cause an open-ended search. Press the same button to retry a failed page.
Clew checks the visible pages again before following a fresh cursor. A page
with only duplicates or rows from another outcome can advance automatically,
up to three empty pages per press.

Live arrivals appear above older rows in their group, including before the
first press. If many withdrawals hide a burst of arrivals, the three-page
limit can leave a previously visible row unconfirmed. For example, if 30
unseen Asks disappear and 31 arrive while page two loads, the total grows
by only one. Clew drops rows it cannot recheck. Use Show more to reach
them again.

The paging check uses 60 synthetic deliveries in both scopes and delays
panel reads by two seconds. It also inserts six Asks during a page request,
withdraws one, and inserts another 36 while checking order and focus. Set
`CLEW_PICTURES` to an existing directory to save the loading and retry states.

## Shared writing

Replies (including Reader, For you and separate thread windows), New thread,
message edits and Knowledge Ask use the same writing keys as Today.
Control-W deletes the preceding word. Control-U and Control-K delete to the
start and end of the line. On a Mac, Control-A and Control-E move to those
ends. Elsewhere Control-A stays Select All. Option-Up and Option-Down move
a line, list item or selected block. Command-Z undoes each change. When
the mention picker is open, plain arrows still choose a person.

Run `node clew/check-mentions.mjs FIXTURE SCRATCH [CHECKOUT] --writing-keys`
for keyboard and Undo checks at 390 and 1440 px in Chromium and WebKit.
The check uses Mac and non-Mac platform values on the same host. It verifies
that Clew leaves non-Mac Control-A to the browser.

`src/new-thread.mjs` holds a lease for the current thread and opens a separate
topic lease on demand for New thread. A quick Close and reopen reuses it.
`src/reply.mjs` mounts one field at a time. While writing,
`#reply[data-reply-target]` identifies the message that must stay readable.
A refresh retains this message separately from the initial scroll target.
The host stays in the document flow, including when the keyboard shrinks
the visual viewport. A short thread can borrow space below the field
so a live arrival leaves the focused reply at the same screen position.
The short reply check types 30 keys across an arrival at 390 × 844 and
390 × 240 with both folded and expanded history. No input or scroll event
redraws the feed. Ordinary topic, thread and timestamp clicks and history
navigation first keep the last edit locally. A retired visit releases its
writer without waiting for the network.

`src/writer.mjs` uses the shared Editor, EditorSession, Uploads and recovery
journal. The browser keeps the selected message ID per board, user and topic.
Writing, attachments and operation IDs stay in their existing stores.
Whispers and saved choices that this public field cannot display require
the full editor.

Clew holds one Web Lock per writer destination through each scoped draft
check and save or send. When another tab sends, the next edit can use a
verified empty successor. A competing draft pauses autosave while typing
continues. Show it and Copy expose only supported public text. Before
sending over it, Clew writes that text to the writer’s recovery journal
and reads it back. If verification fails, the writer can cancel or explicitly
accept losing the other draft. A different browser profile, device or client
does not share the lock and can still write between the check and the command.

Before a save or send, Clew checks up to 20 unsent entries alongside the
draft. Rejected attempts can precede interrupted sends. Each unresolved
reply must have different words or attachments, and an unfinished New thread
keeps its reservation. A partial list stops the write and leaves typing enabled.
Before changing reply cycles, Clew verifies up to 20 intervening submissions
for that source and compares the current words and attachments with every
confirmed send. A match, incomplete history or failed read leaves the field
editable and stops publication. Send retries busy reads for up to 15 seconds.
Waiting for a different tab has a separate 15-second limit that applies only
until the tab acquires the lock. It cannot cancel a dispatched command.

## Opening records

Clew uses the shared opening recorder. It starts a cold visit before bootstrap
and a switch on navigation. The first card mark follows insertion into the
message list. Completion waits for the reply journal. A superseded visit
cannot finish. A visit without a topic has no opening to report.

When Core refuses a destination, clear the view and writer immediately.
The authenticated session can send one refusal record without the destination
or success milestones. A new visit, expired session or changed authority
cancels that report.

Clew labels its diagnostic reads with `X-AIM-Page: clew`. The authenticated
bootstrap returns an extra `clew_build` only for this page. A record requires
that stamp to match the running module and the latest confirmed session.
The label grants no access and does not change the read sharing key.

## Reading settings

Use **You** at the bottom of Topics to open Settings. The page and its
stylesheet load on demand. Only three booleans are kept locally, scoped to
the signed-in actor and instance. When storage is blocked, choices last
until the page closes. There is no cross-device sync.

Header chooses how much of the title stays visible while scrolling.
Sentence light highlights the mapped passage under the pointer or finger.
Stay open expands already loaded history and suppresses automatic folding.
Older pages still require Load more messages. Manual folds and starred
messages keep their individual rules. The topic button, Escape and Back
return to the same visit and writing journal. If the reply box still fits
on screen, the field regains focus. If you scrolled up to read, your
draft and selection stay in place without pulling you back down.

Everything else opens the full page in another tab. Health and People
have direct destinations. People requires explicit administrative access.
Other rows give directions from Settings on the full page.

## Middle column

The dark palette and layout variables live in `public/clew.css`. The four
local Instrument Sans files and their license are under `public/fonts/`.
The message rows and editor can use the named colors and column insets.
Code and tables reset the extra word spacing used for prose.

## Check in a disposable checkout

The Node suite checks each JavaScript module under `clew/src/` and follows
its imports into `web/`, including the lazy Team cards. It reports unbound
names by file, line and column. Qualify ambiguous globals such as `window.focus()`
so a missing local helper cannot silently call the browser.

The test imports a checked-in, test-only parser. No install is needed to
run the tests. To update the parser, install the pinned packages as in Build,
run `node tools/web-bundle/build-clew-parser.mjs`, and commit the result.
Use `node tools/web-bundle/build-clew-parser.mjs --check` to verify the bytes.

Use the normal machine admission tool for checks. From the checkout root, run

```sh
(cd tests && PYTHONPATH=.. /usr/bin/python3 -B -m unittest test_web_build test_people_http_352 test_clew_2178)
node --test clew/*.test.mjs
node clew/check-webkit-reload.mjs
node clew/check-for-you.mjs "$FIXTURE" "$SCRATCH"
node clew/check-for-you-paging.mjs "$FIXTURE" "$SCRATCH"
node clew/check-reply.mjs "$FIXTURE" "$SCRATCH"
node clew/check-picture-recovery.mjs "$FIXTURE" "$SCRATCH"
node clew/check-queued-send.mjs "$FIXTURE" "$SCRATCH"
node clew/check-fold-reply.mjs "$FIXTURE" "$SCRATCH"
node clew/check-reply-drafts.mjs "$FIXTURE" "$SCRATCH"
node clew/check-short-reply.mjs "$SCRATCH"
node clew/check-draft-retry.mjs "$SCRATCH"
node clew/check-new-thread.mjs "$FIXTURE" "$SCRATCH"
node clew/check-keys.mjs "$FIXTURE" "$SCRATCH"
node clew/check-thread-rename.mjs "$FIXTURE" "$SCRATCH"
node clew/check-settings.mjs "$FIXTURE" "$SCRATCH"
node clew/check-topics.mjs "$FIXTURE" "$SCRATCH"
node clew/check-hover.mjs "$FIXTURE" "$SCRATCH"
node clew/check-restart.mjs "$FIXTURE" "$SCRATCH"
node clew/check-list-retry.mjs "$FIXTURE" "$SCRATCH"
node clew/check-quiet-refresh.mjs "$FIXTURE" "$SCRATCH"
node clew/check-folder-refresh.mjs "$FIXTURE" "$SCRATCH"
node clew/check-folder-keys.mjs "$FIXTURE" "$SCRATCH"
node clew/check-cover.mjs "$FIXTURE" "$SCRATCH"
node clew/check-notebook-links.mjs "$FIXTURE" "$SCRATCH"
node clew/check-outcomes.mjs "$FIXTURE" "$SCRATCH"
node clew/check-topic-page.mjs "$FIXTURE" "$SCRATCH"
node clew/check-hands.mjs "$FIXTURE" "$SCRATCH"
CLEW_PROBE="$(dirname "$FIXTURE")/clew_probe.mjs" node clew/check-entry.mjs "$FIXTURE" "$SCRATCH" --shapes "$SHAPES" --sample-only
```

Set `FIXTURE` to the absolute path of the isolated launcher
`tools/clew_fixture.py` from the fixture checkout (2177). `SCRATCH` is an existing
private directory on the external disk. `SHAPES` holds the three synthetic JSON
samples. Omitting both final options uses placeholder topics. Set `AIM_CHROME`
to Chrome for Testing and `AIM_PLAYWRIGHT_CORE` to the Playwright Core directory
matching the installed WebKit.

Checks that navigate a page more than once use `watchPage(page)` for
`goto`, `reload`, `goBack` and `goForward`. Assert that `visits.failures()` is
empty after the page settles. Each WebKit access-control error needs its
own exact-URL fetch cancellation from the outgoing main frame, within 50 ms
of a check-initiated document navigation. A second document change or a
refusal still in progress rules out a match. Failures include redacted request
timings. The loopback reload check verifies 20 cancellations and a real
refused read. The unit tests replay the extra error WebKit sometimes emits.

The cover check supplies short and long covers in the loopback opening
response and stubs the refresh receipt. It checks the target and revision,
the section tabs, cover replacement and the held name in both engines at
three widths. Opening the drop-down keeps one cover in the document.
Moving it beside the chat anchors the first readable message as text
wraps. The phone keeps the drop-down and omits the side view. Set
`CLEW_CAPTURE_DIR` to keep the screenshots on the external disk.

The entry check opens each page in a fresh context on the same new loopback
instance. It requires the original startup module on the default page and
rejects it on Clew. Each JSON line reports external script and CSS request
counts, decoded body bytes and encoded body bytes from Content-Length.
Headers, inline scripts, HTML and API responses are excluded. These are
cold asset measurements. Opening latency needs the separate paired driver.

Set `CLEW_PICTURES` to an existing directory to capture the dark middle
column at 1440, 1280 and 390 pixels. The checks measure the type, insets,
font requests and overflow in each browser even without screenshots.
`check-messages.mjs` also supplies fixed example bylines, times and text
on a separate synthetic opening to measure peer and own bubbles, gaps,
date changes, attribution and unavailable messages. `check-words.mjs`
tests a verified local picture, an unavailable picture, an external URL,
a mismatched revision, a successful retry and disposal on topic change.

Run `node clew/check-pictures.mjs FIXTURE SCRATCH [CHECKOUT]` to check the
thread and Reader viewer with synthetic PNGs at 1440, 1280 and 390 pixels.
It checks native taps in both engines, touch swipes and pinch in Chromium,
and pointer dragging and a simulated pinch in WebKit. It also checks the
pop-out, draft, scroll and keyboard focus after dismissal. A native drag
selects a caption before a delayed image arrives. The check compares the
selection text and both screen coordinates in threads and Reader, including
short messages and a right-aligned caption. Set `CLEW_PICTURES` to save
the previews.

On Clew the check also switches among the three topics, follows ten posts
elsewhere without another opening, verifies a reply in the open topic via
WebSocket and covers a busy first read and topic list. It follows a message
link, uses Back and Forward, releases a late read and simulates a cross-tab
identity change. With `CLEW_PROBE` it checks the first two external marks
and the retained count. The reply-ready mark needs an enabled editor and a
real keystroke. Check the actual recording receipts for cold visits and
switches, including history navigation and linked messages. A mismatched
stamp and a superseded visit must produce no record.

The phone interaction uses a stub credential and synthetic responses. The HTTP
tests exercise the real people listener with disposable sessions, including
invalid and duplicate cookies, passive probes and alternating people.

The restart check marks the synthetic bootstrap as a person, stalls and drops
passive checks, and exercises the existing session renewal against the local
listener. Both browsers must keep the page, cursor, draft, menu and reading
position. A held send resumes once after identity confirmation. A sign-in
page or different actor clears the reader and cancels that recovery. A tab
without access to the account marker stays covered on return until checked.
The check also fails a first opening and three refreshes. On an empty page
Retry sits above the feed and leaves no space after recovery. With messages on screen the connection note holds
Retry clear of the writer and For you. Keyboard Retry and a successful wake
must clear it without shifting a message by more than 0.5 px.
Set `CLEW_CAPTURE_DIR` for 1440px and 390px pictures of both notices.

The quiet refresh check advances the retry delays on a disposable board.
It refuses topic and list reads separately and together, queues arrivals,
checks the warning at 30 seconds and exercises Retry, navigation and page
closure. It runs in Chromium and WebKit at 1440 and 390 px. To capture the
quiet, warning and recovered states at 1280 and 390 px, set
`CLEW_CAPTURE_DIR` to an existing directory. For a pre-fix comparison set
`CLEW_CONTROL=1` and pass the control checkout after the scratch directory.

The reply check uses fresh placeholder boards in Chromium and WebKit.
It tests taps, a reduced viewport, the last line of a long message, 30 keys
around a live arrival, an edit in the same turn as a topic switch with the
previous save receipt delayed, draft growth and restoration, two pasted
pictures with the same name, their layout and recovery after Back,
file attachment and removal, a simulated refusal, and two real sends. The
second send loses its receipt and must recover without an extra post.
Set `CLEW_CAPTURE_DIR` to an existing directory to check the shared column
styles and capture all three widths. Set `CLEW_PASTE_CAPTURES` to an existing
directory for picture previews at those widths and 320px. The reduced viewport represents
keyboard space. Hardware keyboard tests and speed comparisons run separately.

The queued Send check holds uploads in each writing surface and checks
the first button change, cancellation, retry and a lost receipt on reload.
Set `CLEW_PICTURES` for the 390 and 1280 px waiting and recovery states.
On a combined build with mention choices, set `CLEW_ROSTER=1` for both
completion orders and a changed and restored name.

The picture recovery check uses a second page to hold the writer’s Web Lock
while a reply reloads. It compares the selected image with the frozen and
published references, including after refusal and retry. Other cases lose
the local bytes, the draft reference, or the upload receipt. A thread opened
in a separate window must respect the same lock. The clipboard events use
synthetic files and text. Set `CLEW_PICTURES` to an existing directory for
390 and 1440 px previews.

The new-thread check exercises separate reply and topic drafts, the picture
preview, refusal, delayed confirmation, Back and Forward, a lost receipt
across reload and a late receipt after leaving. Set `CLEW_CAPTURE_DIR`
for synthetic screenshots at 1440, 1280 and 390 pixels.

`check-history.mjs` first loads older messages from the local Core instance.
It then gives the isolated reader a five-message thread and
a 379-message thread. It follows the dossier's own older cursor and tests
the 300-record ceiling, arrival while reading, a late header, Back and
reload. History stores a scoped message ID and its viewport coordinate,
plus the reply ID for an unaddressed visit. The draft store owns the words.

Every confirmed gap between loaded replies has a “Load more messages” control.
Clew tracks adjacency from the dossier's contiguous replies, since global
sequence numbers also include other topics. Numeric page boundaries allow
the backwards-only dossier cursor to refill an evicted page on the way
down. The browser test walks every message back to the end. Set
`CLEW_LONG_HISTORY=1` to include a 1,250-message thread as well.

`check-folds.mjs` runs with the entry checks at 1440, 1280 and 390 px.
It holds back the total while opening and closing the same button, then
checks the day, count, reading position, keyboard, taps, Reader and writer.
`check-history.mjs` also traverses gaps inside the expanded history.
The tab stores up to 300 manual fold choices per reader and topic by
message ID. A second edge and a disclosure show what is hidden. The
first tap or click opens a fold. A reader who opened a fold can fold it
again with the Fold button. Opening a reply shows its target in full with
the same button if the message can fold. X, the message menu and the
button then control the fold across live updates, even after Send. Opening
a new reply shows the target in full again. Starred messages stay open.
`check-fold-reply.mjs` verifies the draft, caret, recipient, saved reply and
target through these actions at 390 and 1280 px in both browsers.
An automatic fold leaves the last line visible when the disclosure would
take more room than that line and there is nothing else to reveal.
The visible counts stay outside copied passages and quotes.


Run `node clew/check-foreground.mjs "$FIXTURE" "$SCRATCH" "$CHECKOUT"`
on a disposable board. Send, saved edits, Ask answers and Retry go straight
to a foreground topic opening. It also confirms any older cards still in
view. Passive arrivals follow the two change cursors in the background.
The check refuses background reads for ten seconds, releases an older
snapshot last, and races a written answer against the For you count in
both orders. The Later cases check a confirmed snooze in Everywhere and
the current outcome, a Live update ahead of the receipt, and a preview
under Ready for you. An older panel must still update the other Ask
without restoring the snoozed row or the old count.
Each case runs in Chromium and WebKit at 390 and 1440 px.
Append case names such as `history`, `local` or `live-first` to run a subset.
The output records foreground behavior and list warnings separately.
A warning on either surface fails the full run, including a list warning
from a background retry unrelated to the saved action.

Use `node clew/check-send-timing.mjs "$FIXTURE" "$SCRATCH" "$CHECKOUT"`
on the same disposable fixture for private Send timings. A press starts
one clock for a new draft. Any remaining mention verification,
preparation, publication and the foreground read share that clock. Lookup
time before the press is excluded. Editing during the wait cancels the
send and records an incomplete attempt. Only confirmed message content
still visible in the reading column through two frames earns
`send_canonical_dom`. A covered card or a For you answer in another topic
can be published successfully with incomplete display timing. A refresh of
an unrelated topic stays outside the record. It counts requests made with
this timer, including the For you source check. To fit 32 phases and 4 KB
it keeps the latest attempt for preparation, publication, opening and up
to two other calls. All pages contribute to total time and read failures.
The check holds one report across the next Send and verifies that Core
accepts the records without draft text, message IDs or command IDs.

Run `check-unread.mjs` with the same fixture and scratch arguments as
`check-reply.mjs`. It checks a send after six messages, a refresh marking
eight read, and sparse openings with 14 and 60 unread messages. The send
uses the disposable board. The read transition uses a synthetic opening.
The test holds a background request across an arrival, a read receipt
and a manual press. It checks the replacement cursor and rejects the
late page, including when both requests have the same cursor.

Once the first card paints, a break touching an unread message can start
one background page of up to 40 replies. An opening that interrupts it
restarts the read from the new cursor, even if the visible replies were
just marked read. A manual press or a non-busy error stops the preview.
A busy preview uses the shared retry schedule for up to 30 seconds, then
returns control to Load more. When new replies leave a gap, automatic
catch-up uses the same schedule. After 30 seconds of refusals its loading
row offers Retry. A successful read resumes paging from the current gap.
Manual paging uses a foreground read.
The New line uses a thread unread total when available. With only a
partial preview it shows a lower bound such as “48+ new” until gaps
among the new replies close. When a gap crosses the New
divider and another follows it, the label says “Earlier messages” until
the number before New is known. On a refused page, the manual controls
remain available. Updates leave previously shown messages open until
they are off screen and scrolling has stopped for 250 ms.

## Keyboard navigation

The session listens once for the shared pane keys. Left and Right move among
visible topics, messages and other threads. Up, Down, Home and End stay in
the focused list, including folders and More topics at every level.
Right opens a folder, then moves to its first child. Left closes an open
folder or moves to the parent. Return and Space toggle a folder. Left from
messages returns to the current topic or the closed folder containing it.
More topics keeps focus while loading. When the last page arrives, focus
moves to its first new topic if the button still had focus.

Run `node clew/check-folder-keys.mjs "$FIXTURE" "$SCRATCH"` to check the
keyboard path and a live arrival at 1280 pixels in Chromium and WebKit.
Set `CLEW_PICTURES` to save the closed, open and nested focus rings.

The feed returns
to the lit message, the last focused one, the oldest unread or a visible row.
Up and Down move from the message lit by a click or tap. The light and
keyboard ring follow the same bubble. X folds or reopens that message.
A visible history gap is a keyboard stop. Arrowing past it loads nothing.
Moving focus reads only mounted rows. Return on a link uses the existing
guarded navigation. Menus, text fields and the reply editor keep their keys.

The outline and thread owners can supply `openAll(row)`, `foldAll(row)`
and `finishThread(id)` to `mountKeys`. Shift-Command-Right acts only when
the corresponding owner is available. Command-Return on a topic uses
`#new-thread` here or `navigate(href, { write: true })` elsewhere once
the composer is installed. This checkout has the navigation links and
reply editor. Its tests check the other owners' contracts separately.

Run the keyboard check with the placeholder fixture. Set `CLEW_PICTURES`
to capture focus in each list in Chromium and WebKit at 1440, 1280 and
390 pixels. An optional third argument supplies another checkout to serve
with the same driver. The check supplies synthetic unread replies and a
temporary new-thread button. It never posts a new thread. At 1440 and 390
the test also clicks or taps, moves the light in both directions and checks
the ring on plain, folded, reader-authored and code messages.

## Ask cards

`src/ask.mjs` renders one public Ask from the reader's confirmed record.
The caller provides the pinned instance and an authority reader, the visit's
abort signal, the API, and the reply writer. “Answer in your own words” passes
the exact Ask ID and a callback to that writer. The writer calls back after
Core confirms a reply that answers that Ask. Choice, permission and snooze
use matching recorded receipts. A confirmed answer or snooze replaces the
card with one line and preserves the reading position when the card is above
the viewport. An unconfirmed press keeps its operation until a lookup or
identical retry confirms it. Mounting the card needs no API read and never
examines topic history.

The thread, For you and Team use the shared message formatter for the question
and description. The stored question leads, with its original markup when the
paragraph is still present. Other paragraphs keep their order. Only a plain
opening address to the reader is removed. Team can reuse the full body from
the same open topic and revision. Otherwise it displays the prompt supplied
with the card. Links open separately. Up to three choices appear together.
With a longer list and a suggestion, revealing the other choices moves focus
without posting an answer.

Run `node clew/check-ask-format.mjs /path/to/clew_fixture.py /path/to/scratch`
on the disposable board with the browser variables above. Set `CLEW_PICTURES`
to an existing directory for desktop and phone previews.

The isolated `fixtures/ask.html` uses synthetic content and command receipts
for visual and interaction checks. It sends no requests to Core. Run
`node clew/check-ask.mjs` with the Chrome for Testing and Playwright variables
above. To save pictures, set `CLEW_ASK_CAPTURES` to an existing directory.

### Thread windows

On desktop, choose **Open in → Window** from a thread, a message, or
Reader’s More menu. The row marked “in its own window” brings that
window forward. Use **Bring back** or close the window to return to the
thread. If the original page has closed, **Bring back** expands the window
into a regular Clew page. A blocked popup offers **Open in a tab**.

The menu module creates a window only on request. The new page checks
its own session and opens the ordinary journal. Its fragment identifies a
tab-local handoff. The two windows exchange only account and thread IDs,
the journal pointer, selection offsets and a reading anchor. The browser
lock protects the saved text and files. If storage opens after the writer
has retired, the original visit immediately releases that lock. The page
remembers each thread’s writer ID in session storage so a sibling thread’s
local file can reopen even while its save is waiting for the server.
Before acknowledging Bring back, the original page keeps the writer ID
and reply target together for that account, topic and thread. Native close
uses the latest reported pair. If another upload prevents navigation, retry
its device save and open the returning thread from the list. The pointer
is cleared when that editor opens successfully.
On an upgrade from a single writer per topic, the tab keeps the original
writer ID for New thread and for replies it has yet to open. It moves
only the matching reply through the journal’s locked recovery transaction.
An older build can reopen the current migrated reply on rollback.

Use `node clew/check-thread-window.mjs FIXTURE SCRATCH [CHECKOUT]` with the
disposable board and browser settings above. Set `CLEW_PICTURES` to an
existing directory to save the five views in each engine. On a combined
checkout with draft recovery, append `--retry` after the checkout path to
delay a successful Retry instead of delaying the initial storage open.
Set `CLEW_PREVIOUS_APP` to the previous build’s `clew/public/app.mjs`
to check two local file drafts across reload, upgrade and rollback in
the same tab, including a sibling draft while the first window is away.

### Menus

Point at a message or press Tab from a focused card to reach its shared
action bar. On a phone, tap the message once to show the bar at the bottom
of the screen. Fold it with More or X. Reply starts the writer for that message.
Thumbs up and React use the reader's reaction revisions. The pin here
belongs to the message. The thread menu pins the entire thread.
On your own messages, Reply, Pin and More keep their phone positions.
On desktop, the bar sits beside bubbles narrower than 340px. On wider
messages it sits at the right of the name line, clear of the focus outline.
If needed it extends into the right margin, shortening the name only at
the edge of the column and leaving Edited visible. Your own credits and
edit labels use the right, so the bar stays on the left. When that label
fills the line, the bar overlaps the bubble’s top padding.
As the message scrolls under the heading, the bar stays six pixels below the held title until the bottom
of the bubble carries it away.

Run `node clew/check-message-bar.mjs FIXTURE SCRATCH [CHECKOUT]` to check
both authors, short and wrapped titles, menu placement and the phone dock
on a disposable board. Set `CLEW_PICTURES` to an existing directory to save
the top, middle and end of each desktop case at 1280 and 1440 px.

Use the dots on a message, thread or topic, right-click it, or press
Shift-F10 while it has focus. On a phone, tap the dots or press and hold
a thread or topic row. A single menu is built on demand. Arrows,
Home and End move between actions. Escape returns focus to the opener.
The phone sheet has a caption for the selected item and omits Window.

If the actions are slow to load, Clew shows “Opening the menu…” after
one second. After five seconds, or if startup fails, Try again retries
the same menu and Reload reopens the page. A late download cannot open
a menu by itself. Escape or a press elsewhere cancels the request.

Unread counts can change while the menu stays open. A topic change that
affects available actions closes it. While Clew checks the topic, only
Topic settings and Copy link work. They remain available if the check
times out or the service is busy. A refused or mismatched read closes
the menu. To retry after a failed check, open the menu again.

With focus on a message, Return or R starts a reply, Space opens Reader
and Option-K opens filing for the message's public thread. Command-Return
also replies from the message menu. The editor keeps its own keys. These
shortcuts use the focused card ID, so they can be tested independently of
the arrow navigation change. The writer keeps a separate draft per target.

For actions that need more than the loaded thread previews, Clew opens
the full page at the selected item. This includes moving or joining
threads, renaming, moving to Trash, starting from a quote and topic
settings. The address can open a control but cannot commit a change.
Direct writes use the current reader's authority and the relevant Core
revision. If the result is uncertain, choosing the same action again in
this tab retries the original operation. Reloading drops this in-memory
retry state. Check the current record before trying again after a reload.

Run `node clew/check-menus.mjs FIXTURE SCRATCH [CHECKOUT]` with the same
browser environment as the entry checks. Use only the disposable fixture.
The driver changes reader preferences and records in a fresh instance per
width and engine. Set `CLEW_PICTURES` to an existing directory to capture
the bar, reactions, rows and menus. The optional checkout serves the base to the same driver.

Run `node clew/check-nested-menus.mjs FIXTURE SCRATCH [CHECKOUT]` in the
same environment for live arrivals, edge taps, startup recovery, refused
replies and access checks. The driver holds the first download past the
retry, throws after listeners attach and rejects two successive downloads.
It uses the local synthetic board only.

More threads loads display rows without changing the reader's message
set. To open an active row's menu in either list, Clew reads that one
opener and keeps the filing boundary shown in the list. Escape, scrolling
the row away and a change of topic cancel a pending lookup.

## Pinned pieces

Pinned shares the topic tabs with Feed, Team and Knowledge. It keeps the
reader and its draft mounted while the reading column shows the saved pieces.
Escape, Feed or Back returns to the same place. The page has its own phone
navigation bar. The topic and thread lists stay available on desktop.

Every topic visit reads the pin summary after first paint, including the
topic home and threads without a public reply target. The side list uses
only the name and a source timestamp when available. It reserves no space
for old results. Opening Pinned shows the current visit’s cached pieces
immediately while it rechecks the summary. The most recently selected
row gets focus, including on Forward.
For an edited message the heading shows the last edit and the caption gives
the original send time. The caption reveals changes when available.
Keep beside the chat still opens the full piece beside the reader.

Run `node clew/check-pins.mjs "$FIXTURE" "$TMPDIR" "$CHECKOUT"` using the
loopback helper and browser settings below. The check exercises both
browsers at 390, 1280 and 1728 px. Set `CLEW_CONTROL=1` with the previous
checkout to reproduce the modal and missing home and read-only summaries.

Run `node clew/check-tables.mjs "$FIXTURE" "$TMPDIR" "$CHECKOUT"` for
message and pinned tables in Chromium and WebKit at 390, 1280 and 1728 px.
The disposable board includes long code and prose beside a compact table,
a four-column table and a word wider than the reply box. The check covers
fold counts, focus, selection, Reader, menus, pinned edits, quoted tables,
quote-only pins and side scrolling. Set `CLEW_PICTURES` to a directory for screenshots.

Clew asks for pin hits on the private change cursor. Topic reloads also
invalidate the summary because they can skip the rest of the window.
A burst shares a background read. Each piece keeps its own button and
body until changed content is ready. Covers, threads and wiki pages
have no body revision in the summary, so an ambiguous hit rechecks
open pieces of the affected kind. A removed file can leave a message’s
edit time unchanged. Reloads and reopening also check attachments
on cached messages and on replies inside pinned threads. Unchanged files
keep the same controls.
Collapsing during an edit keeps the latest confirmed title and time.
Leaving the topic releases the cache.

Run `node clew/check-live-pins.mjs "$FIXTURE" "$TMPDIR" "$CHECKOUT"`
to check remote edits, focus and scroll, Add, cached reopening, failed
refreshes, simultaneous changes, unpinning and retraction in Chromium
and WebKit at 390 and 1280 px. Set `CLEW_PICTURES` to an existing
directory for before and after desktop pictures.

## Team list

Feed and Team share one tab row beneath the title. It scrolls away
under the desktop header. Team opens in the reading column. It keeps the visit and the reply draft
mounted. Back and Feed uncover them. The Team module, stylesheet and list
reads start only on open. Add reads the directory only when selected.
Message opens a public thread addressed to the selected participant.
An existing thread draft keeps its original audience.

Open Cards from Team to see the topic’s participating agents. Card scripts,
styles and reads start on that action. Core requires outcome membership
for the team read, even when a guest can open the topic. While Setup saves,
Back, Feed and repeated clicks on a card’s topic link keep the editor open.
After the save, a normal topic click checks the draft before navigating.

The initial activity read uses the latest 50 topic messages or the server
page limit, whichever is smaller. A plus marks a lower bound for today.
Older activity extends the count one page at a time. For an outcome agent
without a visible line, one optional batch can supply a public excerpt
from this topic. Neither reader-private messages nor removed or withdrawn
posts contribute to the count. Undo needs management permission and the
membership epoch recorded by Add. After a lost receipt, Check change
uses the same operation ID in this session.

Run `node clew/check-team.mjs FIXTURE SCRATCH [CHECKOUT]` in the same
browser environment as the entry checks. The driver adds and removes
synthetic members and publishes an addressed message on a disposable
loopback board per engine and width. Set `CLEW_PICTURES` to an existing
directory to capture Feed, List and Add.

## Inline mentions

Type @ in a reply, New thread, Reader, a thread window, a message edit or
a Knowledge question. Participants who wrote in the current thread appear
first. The topic roster supplies every name. Arrow keys move through them,
Return or Tab inserts the selected name, and Escape dismisses the list.
In a reply, Command-Return sends exactly what you typed, even with a
suggestion selected. Picking a name edits only the text.

Desktop choices open below the field when six rows or all matches fit.
Otherwise they open above it. Widening a search keeps the list on the
same side. Extra matches scroll within the available space. On phones,
swipe the single row above the text. A faded edge indicates more names
on that side.

The shared composer rules determine the mention token. Clew checks
names and handles against the outcome team as well as topic participants
and reserves broadcast words. If the team is unavailable, suggestions
stay closed. You can still write.

A selection inserts immediately. You can keep typing while Clew rechecks
the name. If it has become ambiguous, Clew removes just the name, keeps
the @ and your other words, and offers the updated choices. If the check
fails, your text stays intact. Send waits for the check. Editing text or
changing files during that wait cancels the pending send. Press Send again
to submit the changed draft. Core resolves recipients on send.

Run `node clew/check-mentions.mjs FIXTURE SCRATCH [CHECKOUT]` with the
entry checks’ browser environment. It creates a disposable loopback board
with twelve choices. Set `CLEW_PICTURES` to an existing directory to
capture both engines. The phone viewport leaves 520 px above the keyboard.
Use `CLEW_CONTROL=1` only to reproduce the missing picker on Release 1282.
Verify keyboard retention separately with an iPhone or iOS simulator.
