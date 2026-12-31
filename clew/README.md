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

`src/reply.mjs` opens the
journal for the incoming visit and closes it on abort. The future reply
editor receives the host, session, topic, editor state, signal and refresh
function there. Its writer survives content refreshes.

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
real keystroke. The separate timing comparison needs the opening-record build.

The phone interaction uses a stub credential and synthetic responses. The HTTP
tests exercise the real people listener with disposable sessions, including
invalid and duplicate cookies, passive probes and alternating people.
