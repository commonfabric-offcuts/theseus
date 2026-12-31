# Clew entry on the isolated branch

Open `/clew/?topic=trail` on the disposable fixture. Select a topic on the page to switch without reloading.
The server loads `clew/public/` into its own immutable snapshot beside `web/`.
Only the two document addresses `/clew` and `/clew/` select that page. Its
scripts and styles use `/b/<Clew stamp>/`. The default entry and `/api/build`
keep the original page’s stamp. Both listeners use the same session checks and
cache rules as the default entry.

## Build

Use the pinned Rollup installation from the repository root.

```sh
npm ci --prefix tools/web-bundle --ignore-scripts --no-audit --no-fund
node clew/bundle.mjs
node clew/bundle.mjs --check
```

Edit `clew/src/` for JavaScript and commit the generated entry files in
`clew/public/` with the change. Import shared source modules directly from
`../../web/` at build time. Put new files, styles and any adaptations under
`clew/`. Adding modules to `web/` can invalidate the original startup archive.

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

## Reply

Open a message with `/clew/?topic=orchard&message=<id>`. Otherwise the
field resumes a draft in the open thread or addresses its newest public
message. A thread with no public message is read-only. An empty topic uses its topic draft. Tap the compact field
to expand it. Text wraps and grows from two lines, including restored text.
Enter inserts a line break and Command-Enter sends. Paste images or pick files.
Pictures appear above their names while uploading and when a draft reopens.
Each selection has its own preview and Remove button, even for identical names.
Use Check confirmation and Continue upload to recover interrupted attachments.
Close or Escape keeps the draft. Check send looks up an interrupted submission.

`src/reply.mjs` keeps one field and journal for the visit. While writing,
`#reply[data-reply-target]` identifies the message that must stay readable.
A refresh retains this message separately from the initial scroll target.
The host stays in the document flow, including when the keyboard shrinks
the visual viewport. No input or scroll event redraws the feed. Ordinary
topic, thread and timestamp clicks and history navigation first keep the last edit
locally. A retired visit releases its writer without waiting for the network.

`src/writer.mjs` uses the shared Editor, EditorSession, Uploads and recovery
journal. The browser keeps the selected message ID per board, user and topic.
Writing, attachments and operation IDs stay in their existing stores.
Whispers and saved choices that this public field cannot display require
the full editor.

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

## Middle column

The dark palette and layout variables live in `public/clew.css`. The four
local Instrument Sans files and their license are under `public/fonts/`.
The message rows and editor can use the named colors and column insets.
Code and tables reset the extra word spacing used for prose.

## Check in a disposable checkout

Use the normal machine admission tool for checks. From the checkout root, run

```sh
(cd tests && PYTHONPATH=.. /usr/bin/python3 -B -m unittest test_web_build test_people_http_352 test_clew_2178)
node --test clew/*.test.mjs
node clew/check-reply.mjs "$FIXTURE" "$SCRATCH"
node clew/check-keys.mjs "$FIXTURE" "$SCRATCH"
CLEW_PROBE="$(dirname "$FIXTURE")/clew_probe.mjs" node clew/check-entry.mjs "$FIXTURE" "$SCRATCH" --shapes "$SHAPES" --sample-only
```

Set `FIXTURE` to the absolute path of the isolated launcher
`tools/clew_fixture.py` from the fixture checkout (2177). `SCRATCH` is an existing
private directory on the external disk. `SHAPES` holds the three synthetic JSON
samples. Omitting both final options uses placeholder topics. Set `AIM_CHROME`
to Chrome for Testing and `AIM_PLAYWRIGHT_CORE` to the Playwright Core directory
matching the installed WebKit.

The browser check opens each page in a fresh context on the same new loopback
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

`check-history.mjs` first loads older messages from the local Core instance.
It then gives the isolated reader a five-message thread and
a 379-message thread. It follows the dossier's own older cursor and tests
the 300-record ceiling, arrival while reading, a late header, Back and
reload. History stores a scoped message ID and its viewport coordinate,
plus the reply ID for an unaddressed visit. The draft store owns the words.

Every gap between loaded replies has a “Load more messages” control.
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
message ID. The message text stays in the existing reader.

## Keyboard navigation

The session listens once for the shared pane keys. Left and Right move among
visible topics, messages and other threads. Up, Down, Home and End stay in
the focused list. The outline returns to the current topic. The feed returns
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
