# Composer width (item 650)

Drag either side of the composer to set its width. It grows and shrinks symmetrically around its center.

The Reader (stacked and Wide) and the New message sheet offer their left and
right outer edges. Moving either edge changes both sides by the same amount
around the window's centre. Height and vertical position keep their existing
rules. Returning to the starting position during one held drag restores the
starting width, including movements back through the origin. With no kept choice,
the initial size is unchanged. The page clips neither side: width is
bounded by the existing maximum and the window; the minimum leaves room for
the existing composer controls. Width is only a presentation choice in the
open page, never writing, a destination, a send or a private-note action.
Each Reader layout keeps its own last chosen outer width. The browser remembers these three
choices across in-place page replacement and reload, per browser and Theseus
instance: Reader Stacked, Reader Wide, and New message. `ReaderLayout` in
`layout.mjs` is the screen-preference storage owner for widths as well as mode
and Wide writing share (.45). `composerWidth` remains storage-free and routes
explicit desktop edge/arrow choices through that owner. These preferences are
not writing, actor-specific records or Core data, and add no preference UI.

On a desktop, opening or changing Reader layout restores that surface's choice,
clamped to the current window and existing CSS minimum/maximum. An automatic
clamp never overwrites the remembered choice: a later larger window restores it.
Missing or malformed choices use the existing defaults: min(72rem, viewport -
48px) for Stacked/New message and min(100rem, viewport - 48px) for Wide. While
the New message sheet is open, mode changes keep its widest outer width. Design
shares that width or grows the sheet to fit both panes. Closing Design gives
the writing the freed room. Beside a docked Notebook, the pencil stays in the
feed column and shows the preview inside the sheet. Closing the sheet clears
any automatic growth and keeps the writer's own width choice. Refused
browser storage leaves the current page's in-memory choices working; it cannot
promise persistence after reconstruction.

At viewport widths of 760px or less, Reader and New message open at the
window's full width **each time**. No saved width applies
there. During use, 650's edge drag and arrow keys still narrow the surface down
to 280px (or the window width if smaller). That narrowing lasts until close;
ordinary redraws preserve it. Phone gestures save no width, so they cannot
replace a remembered desktop choice. Returning to a desktop and opening again
restores the desktop choice.
The topic's composer resting in the feed and Notebook pages keep their existing
layout; these are not new floating composer surfaces.

When the open desktop Pencil sheet is narrower than 584px, its mode tabs
sit above the audience, save status, and Close controls. The audience chip
takes the available width on the second row and ellipsizes long names. A
docked Notebook can narrow the sheet independently of the viewport. Viewports
up to 760px use the phone header layout.

The shared Reader reply bar inside a message card (721) also keeps its card's
width. Its edges are hidden, outside Tab order and inactive while embedded.
Returning the same Reader to its full surface restores its edges and chosen
width for that layout without changing writing or ownership.

Each edge has an accessible name, tooltip, visible neutral grip, and a 44px
hit target. Tab reaches both edges (Option-Tab in Safari); Left/Right on the
edge reached through that focus order moves it as dragging would.
A click alone, vertical dragging, and keys other than Left/Right leave width
alone. Closing, losing capture or cancelling a pointer ends a drag. Opening a
Notebook page in the New message sheet offers no composer edges.

Phone hit ownership correction (9636): the stacked Reader's edge targets sit
beside the reading pane, rather than halfway down the whole dialog where growing
writing can put them over +. Observe the reading pane as well as the dialog so
writing growth and keyboard viewport changes reposition both 44px targets. Their
bottom never extends into the writing pane; width, centring, separator values,
keys and the other surfaces keep their existing rules. The four authenticated
phone tap failures at bed0a0d are the retained native red, not executions of
this branch. Focused geometry/adapter contracts supplement that evidence; native
reach and drag on this correction remain unrun until separately allocated.

Historical declarations in `tests/composer_width_native.mjs` are retained;
every own case includes “item 650”. This source composition keeps the current
base's `tests/reader_compose_native.mjs` without the650 import/registration and
keeps its act ledger and CI inputs unchanged. These are unrun source declarations,
not current-head proof. Each
state is a separate case at 320, 375, 390 and laptop, light and dark, in both
engines; Wide is laptop only, as the actual Reader supports it there only.
States are derived from the adapters and `writingState`: empty, writing,
saving a draft, preparing a send, refused image with Attach as download and
Remove, adopting/read-only, error notice, unavailable access with Retry access,
unconfirmed access, access checking, a historical draft conflict, invalid
composition/read-only, saved-copy discovery/read-only, blocked and ready
runtime-authority recovery, and a private note. New
message has topic access and the same review/recovery branches, but no private
note. Authority recovery blocks Send and adding images while keeping local
typing available; discovery with no local version and invalid composition are
distinct read-only branches. The historical review cases open the dialog by
a native press, read the writing and authority controls, then close it before
resizing the composer. Today Check recovery handles unresolved work. Ordinary
draft saves and offline text restoration need no dialog.
Busy and saving use held real requests. Image refusal, adopting and source
unavailability are seeded on the real owner/state objects, and their actual
DOM adapters paint the controls; the image refusal does not claim to test file
selection or durable Blob capture. New message startup error uses a refused
editor-state read, with no owner or writing; a Reader error is its notice.
The gesture under test always comes from native input, never a handler call.
Chromium narrow cases use native CDP touch; WebKit's public touchscreen API
only offers taps, so its narrow drags use native mouse input, with the same
44px target checks. Physical WebKit finger dragging remains device evidence.

Applied served-source mutants break each side, symmetry, centring, height,
keyboard adjustment and preservation of writing. Additional mutants restore
the origin-discarding guard, remove the edges from Tab order, and disable an
edge in each added access/review state. Each native mutant case requires its
own failed assertion and a fresh original-source control in the same state.
The revised refused-image and startup-error setup also proves the missing-edge red on the base
application sources in the same hosted call, with source bytes read from the
named base commit, not from another checkout.

All measured geometry assertions use named tolerances: 2px for CSS geometry,
0.5px for touch targets. Edge movements are 16px (32px width difference), so
these bounds cannot hide a missing or asymmetric resize. Red-before shots
come from the base application with the new cases only; no before shot is
manufactured. Source snapshots accompany the screenshots.
The embedded card reply hides and disables both edges. Leaving that surface restores the floating width and working controls.
`ui_width_preferences_872.test.mjs` reconstructs actual Reader and New message
adapters with fresh DOM and an in-memory Storage adapter, exercises their real
width handlers and layout owner, and checks phone reopen, clamping, isolation,
refused storage and inactive embedded/Notebook surfaces. It models rectangles
and invokes handlers; it is not native browser, CSS layout, shell navigation or
gesture evidence. The historical native evidence remains bound to its original
sources. No Core migration is needed.
