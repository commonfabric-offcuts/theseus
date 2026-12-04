# Reading colors


At that base, `web/aim.css:2` paints a hovered topic message with `--soft`;
`:18` leaves the reading pane on the dialog background and paints passage
hover with that same `--soft` using an ordinary inline background. Native
selection has its own color. `web/app.mjs:494-505` renders message cards
without an own-author style. `web/reader.mjs:225-315` owns passage boundaries,
hover/range arming and the exact excerpt; this change preserves that behavior.

## Trigger and result

- Opening a message in the Reader shows its source text against the existing
  topic-card hover color (`--soft`). Since agent colors this is per author;
  see "The Reader's page" below. The writing field keeps its background,
  dimensions and contrast. The shared source-text surface uses the same colors
  for Notebook reading.
- Hovering an eligible passage paints black behind light, readable text, with
  the same vertical coverage as selecting that text natively (within one device
  pixel for rasterization). Wrapped lines
  remain distinct and the paint must not change wrapping, spacing or hit areas.
  Native selection stays visually distinct from passage hover.
- A topic message authored by the current actor has a black background and
  light text. Ownership is derived from `item.author_id === bootstrap.actor`,
  never a hard-coded name. Other authors retain their current appearance.
  An own message stays distinguishable when hovered, with a visible border
  treatment; keyboard focus keeps its existing outline.
- These results apply in light/dark themes and laptop/mobile layouts. No new
  control or gesture is introduced. Reader dimensions, writing space, hover
  eligibility, Shift-click range, Return quoting, newline, send and Undo remain
  intact. Nearby writing/control interactions must not arm a passage or send.

## Evidence

Use an isolated instance, origin and actors. Verify native pointer hover and native drag selection on the same
single- and multi-line source text, with screenshots comparing their painted
height. Assert source and writing geometry are unchanged. Check own/other cards
at rest, hover and keyboard focus in both color schemes; repeat at phone width
with native touch and no horizontal overflow. Exercise quote/Undo/newline and
existing send behavior using the current native fixture. Inspect redraw after a
new message and confirm author styling on both old and new cards.

The visual change itself does not change records; red visual evidence is its
regression control. Any new load-bearing test instrument receives an applied
negative control.

## Paint and geometry

Keep the source's direct text children and passage boundaries, its computed 1.7 line height, readable secondary own-card text, a distinct dark-mode border and the existing native input paths.

The source pane uses `--soft`. Passage hover uses a black inline background
and two vertical shadows, extending only paint by half the difference between
the source line height and its inline text height. `Reader.applyLayout` measures
those existing boxes; it adds no padding, children or input behavior. Own cards
receive a class from the current actor comparison and use black with light body,
time and excerpt text. Their border changes on hover; native focus stays visible.

### On Bookends' black ends

A Notebook page on Bookends' black (the sheet, and the rails) lights a passage
under the pointer, and paints words selected, in `#2d2f2e`, the ink at 20% over
the black; the words keep their ink. Both were white with black words, which
read as a flash on black (Tony, Colors #14691; he chose grey for both over a
green selection, #14759). Paper keeps its own accent field.

### The field on a card (item 527)

A passage lit on a topic's or a dossier's card (`web/feed-passages.mjs`) has the
same field as in the Reader: per line, as tall as the Reader's field for the
same words, within a pixel (Tony, Mez en place #5287). The card lights its words
through the CSS highlight `lit-passage`, which paints only their own height, so
the rest is painted behind them as a background layer per line, in
`--lit-field`, never as padding: the card's lines stay where they were, it is
as tall, and they keep their own height, 1.5 times their words' size. The field
is black in the light scheme. In the dark scheme every card's field is the same
grey, `#5e6160`, the ink at 42% over black, because black read as nothing on the
dark tints and read grounds there (item 1009). The person's own card is black in
both schemes and lifts that grey in both, under its own light words. It was
white until Colors #14691, then 20% and 35% grey, which both read as nothing on
a dossier's cards. Each line's layer
is on the background of the box its words show in (`clipBox`): the card, or the
nearest box between the words and the card that clips what overflows it (a code
block or a table that scrolls sideways, a phone's excerpt cut off at a height),
scrolled with its content (`background-attachment: local`). So the field shows
only where its words show, as the Reader's inline field is clipped by the same
boxes, and moves with them as the box, or a card reading on in place, scrolls.
A line's layer joins the words of one block on that line (a paragraph, a list
item, a table's cell), so a lit table's field lies behind each cell's words and
not across the gaps between cells side by side.
As the words wrap anew (the window or the card resized) the layers are laid
again behind the lines they now hold. The Reader's field
height is read from a hidden copy of its text box (`.reading-pane.passage-probe`,
`web/lit-field.mjs`), so a card knows it before the Reader first opens, at the
Reader's phone size as at a laptop's; both use the same `overhang`.

"reading a passage lit on a topic's card and a dossier's at … has a dark field
as tall as the Reader's …" (`native-reading`, `native-webkit-reading`) measures
the painted rows of each line's field in the screenshot on a topic's, a
dossier's and the person's own card and in the Reader, at a laptop's width and
at 390, 375 and 320 pixels with a pointer, in light and dark, and the card's
line positions and height lit and after; its mutants (no field, padding while
lit, the Reader's line height on a card, a black field on the own card) fail.
"reading a lit code block or table on a topic's card and a dossier's at … paints
its field only where its words show …" reads every pixel of the field's colour
on the card against where the lit words show, inside every box that clips them,
and the rows over and under each lit line, before and after the code block or
the table scrolls 300 pixels sideways, at the same four widths in light and dark;
"reading a lit passage on a phone's cut-off excerpt paints no field past where
the excerpt is cut off …" does so on a coarse pointer's excerpt and on a card
scrolling in place; "reading a lit passage on a card keeps its field behind
every lit line as the window narrows and widens …" lights a passage at 1280
wide, narrows the window to 760 and widens it again. Their mutants (every layer
on the card, a field that does not scroll with its box, a resize that lays
nothing again) fail.

`tests/reader_colors_native.mjs` adds one focused check, run by the existing
native fixture with `--colors`. It covers initial paint and automatic WebSocket
arrival, own/other cards at rest and hover, native Tab focus, dark/light contrast,
wrapped passage paint versus actual partial drag selection, exact Return quoting
and Undo, Notebook provenance, and phone-width colors/touch/overflow. Screenshot
pixel bands, rather than DOM rectangles alone, measure the painted height.

The test helper deliberately rejects unsupported PNGs. Its wrong-color control
must return no band; an applied mutant returning a constant band was caught by
that assertion and then restored byte-for-byte. Red and green runs retain their
source snapshots, screenshots and fixture/browser cleanup evidence.

## Native verification

Run the colors mode in Chromium and WebKit. Check painted whitespace between source words and scan two line heights around each text rectangle to catch color spill. Check the source-actions hint in both themes at 4.5:1. [Device evidence](device-evidence.md) describes the observations from each engine and from a physical phone.

## Agent colors

Each agent has its own color. Its cards in a topic are tinted with it across
their whole face, and its name on each card sits on a deeper tint of the same
hue. There is no colored edge, bar or border: the card's border stays the
shared line color on every side. The reader's own messages keep their black.
Other people’s cards start plain. A color you choose for a person tints their
card, name and Reader pane for your view. A message written on someone’s
behalf takes the author’s color while its byline still names the writer.
Hovering an agent's card deepens its tint a little. Hovering a person’s card with a chosen color deepens that tint. A person’s
plain card takes a neutral grey tint on hover (`#eff0f0` light, `#252b2e` dark),
with deeper quiet text for 4.5:1 contrast (`tests/ui_card_hover.test.mjs`).
Under a pointer that can hover, each other card has a neutral ring in the
quiet text color (`--muted`) on all sides, at 3:1 or better against its hover fill.

A dossier an agent began wears the same colour on its folder and its title
bar, across their whole face (item 477, `docs/reply-stacks.md`, "The look"):
the folder is the agent's tag colour mixed a little toward its card, a step
deeper than the cards it holds, and its tab's words keep 4.5:1 or better on it
in every palette colour, light and dark (`tests/ui_folder_colour.test.mjs`).
A person's dossier uses their chosen color when there is one and the neutral
folder otherwise. Here too there is no coloured
edge or bar: a folder and its title bar are the only places a dossier wears
its first poster's colour.

`topic_messages` items carry `author_kind` (`human` or `agent`, from the
actor record), and only an `agent` card is tinted. `web/author-colors.mjs`
gives the team's agents fixed colors and every other agent olive, which no
team agent has: the same agent always gets the same color, on every page and
every device. A person can choose indigo as an override. The colors are classes in
`web/aim.css`, one per palette name, for light and dark, and no other.

The palette has two purples, indigo and violet, not three. Orchid sat 2.4
from violet and 3.6 from rose (CIEDE2000, light cards at chroma 8), and
indigo, violet and orchid read as one lavender in light and one purple in
dark, so orchid left the palette (item 91b). No team agent wore it by
default. A choice of orchid a person made before then is still a row in
`color_choices`; Core reads any kept color the palette no longer offers as
the agent's own (`color: null` in the `colors` view, and the current color
when `color.set` compares a new choice), at the row's revision, so the
revision still only grows. Choosing the agent's own then changes nothing, and
choosing another color moves the revision on. `color.set` refuses orchid like
any name outside the palette. The page never sees orchid: a `colors` answer
naming a color the page cannot draw is refused as unconfirmed, and the page
keeps what it had.

## Reader colors

The Reader shows a colored message in its card's hover color. Changes to a
choice repaint the Reader. Own messages, messages by people without a chosen
color and Notebook pages use a neutral page
(`#eff0f0` light and `#252b2e` dark). The message source view says which kind of actor wrote
it (`author_kind`, as `topic_messages` does), and `paneClass` in
`web/author-colors.mjs` picks the page. On an agent's color in light the
small source-actions hint is darkened to `#56616a`, as on its cards, so every
word on the page keeps 4.5:1 (`tests/ui_author_colors.test.mjs`); the native
colors check samples pixels behind the words in all three sources.

Light tints use enough chroma to distinguish their hues. `tests/ui_author_colors.test.mjs` checks the minimum chroma, separation between fixed tints and separation of the fallback olive. Dark peach uses CIELAB chroma 7 on its card, 7.7 on hover and 11.2 on the name tag.

The other hues stay clear of the warning amber and the red New line. On a tinted light card the quiet text (`--muted`) is darkened to
`#56616a`, and on a tinted dark card the excerpt cue (`--accent`) is lightened
to `#79c7ab`, so that body, name, time and cue all keep at least 4.5:1 on the
card, on its hover, and on the name's tag:

| Color | Light card / name / hover | Dark card / name / hover | Lowest text contrast, light / dark |
|---|---|---|---|
| green | `#e8f1ec` / `#c8e0d2` / `#dfece5` | `#263d35` / `#385a4d` / `#29403a` | 5.21 / 4.64 |
| blue | `#e7f3ff` / `#c6daf1` / `#dbecfc` | `#202d3c` / `#32465d` / `#243242` | 5.26 / 5.44 |
| indigo | `#ececfb` / `#c9cbed` / `#e3e3f7` | `#222339` / `#363759` / `#262740` | 5.01 / 6.06 |
| violet | `#f3ecfb` / `#dacbeb` / `#ebe1f6` | `#2d2438` / `#463757` / `#32283e` | 5.02 / 5.81 |
| rose | `#ffeaf1` / `#edc9d5` / `#fbdfe9` | `#39222a` / `#593641` / `#40262f` | 5.08 / 5.71 |
| peach | `#fff0e5` / `#f1d7c6` / `#fce8da` | `#372d26` / `#57453a` / `#3d312a` | 5.34 / 5.24 |
| cyan | `#e2f8fe` / `#c9e6ed` / `#d5f2fa` | `#223539` / `#365259` / `#263b40` | 5.41 / 4.92 |
| olive | `#f3f8e9` / `#e0e8cf` / `#ecf3df` | `#313626` / `#4c543b` / `#373c2a` | 5.57 / 4.76 |

`tests/ui_author_colors.test.mjs` reads these colors from `aim.css` and holds
every pair to 4.5:1, the name's tint to 1.15 times its card's luminance, and
the rules to no edge or bar. `tests/agent_colors_native.mjs` (run with
`--colors`) checks the painted result: every agent's card and name in light
and dark, at laptop and phone width, from screenshot pixels, and saves those
screenshots for review.

## Hovering your own message

Your own card is black at rest and on hover. Its neutral black border changes to ink on hover. `tests/ui_own_hover.test.mjs`
holds this from `aim.css`, and the native colors check reads the hovered
card's fill from screenshot pixels on both sides.

## Choosing an agent's color

Each agent has a default from the palette. Other people have no default color.
Choose a private color for another person or an agent by clicking their name
on an open card or on their pill among the topic’s people. The picker offers
the palette and a reset to the default or to No color. Inside a dossier a message shown whole keeps its
agent name's pill and a folded row's name is plain words, and a click on a
card's header folds the message (docs/reply-stacks.md, item 471), so there the
color is chosen from the topic's people. The choice is kept by Core, so it follows the person
to every page and device; it changes nothing anyone else sees, and no
message, delivery or wake. Core also accepts choices for other people. A
person's default is the plain card. The reader's own messages stay black.

Contract:

- Record: `color_choices`, one row per (chooser, subject): `color`, a palette
  name or null for the default, and a `revision` that only grows. The default
  is the palette color for an agent and no color for a person. Rows
  are never deleted, so a revision is never reused. Schema version 17 adds the
  table; stepping back to 16 is refused while any row exists, reset rows
  included, since dropping one would restart its revisions.
- Command `color.set`: target `{actor_id}` (a person or agent other than the chooser),
  args `{color}` (a palette name, or null to go back to the default),
  expected `{color_revision}` (the revision the page last read, 0 for none).
  A palette name is the only color accepted: no CSS ever comes from a request.
  A stale revision is refused with the current one, so a late request never
  undoes a newer choice. Choosing the color already chosen changes nothing.
  The choice adds an actor-scoped change (`color`, the subject's id).
- View `colors` (`cursor`, `limit`): the reader's own choices, reset ones
  included, in subject ID order, each `{actor_id, color, color_revision}`, and
  `palette`, the colors a choice may name, in the order a picker offers them.
  Core owns the palette; the browser draws each name as a class in
  `web/aim.css`, and a check holds the two to the same names.

The page reads `colors` when it opens and again when it is shown or focused,
so a choice made on another device is there when the person comes back to
this one. The read at opening, and one a picker or a refused choice waits on,
goes in the foreground read lane, since the first cards wait on it; the read
on focus goes in the background lane; one asked for while another runs runs
after it even if that one fails. A read may land after a choice the page made while it was out, so
each agent keeps whichever choice has the higher revision, and an agent the
read does not list keeps its choice (Core deletes none, so the read had not
seen it). A card's color is the reader's choice for its agent when there is
one, else the agent's default.

The picker (`web/color-picker.mjs`) is a non-modal popover labelled "Color
for" the agent: a swatch per palette color, each a button named for its
color, and "Default (its own color)", with the current choice pressed and
focused. Each swatch shows its color as an agent's name tag wears it (its
`--agent-tag`, the strongest the palette paints for that hue) on the picker's
own background, with the color's name in words under it, in ink at 4.5:1 or
better. The swatches sit four to a row. Each choice that is not the current
one, swatch or Default, has a light frame (`--line`), deepened to the quiet
text color under the pointer; the current one alone is framed in ink and
ringed in ink outside its frame, at 3:1 or better against the picker in both
themes (WCAG 1.4.11), with a check before its name. The check is for the eye:
the button's pressed state says it to a screen reader, and the check is
silent (`content: "✓ " / ""`). A plain `content: "✓ "` declared just before
it keeps the check in a browser that drops the silent form (Safari before 17.4,
Firefox before 128), where a screen reader may then also say it. Default is as wide as its words, one more
choice rather than a bar across the picker, so before any choice it does not
read as a confirm button. A tap on a phone paints no highlight over the picker, an
agent's card or a person's pill; the focus ring still shows. The arrow
keys, Home and End move between them, and Tab goes round them while it is
open; Escape closes it and gives the focus back; a press outside closes it;
pressing the name again closes it. It is placed once, fixed to the window, so when a scroll moves its name away it closes rather than float
away from it, giving the focus back to the name if it held it; a scroll that
leaves the name where it was (to within a pixel), such as the page holding its
place while a message arrives above, leaves it open. A choice closes it once
Core has committed it, and a refusal is said inside it. When the answer is
lost on the way, the picker says it is unknown whether the color was saved and
that a press again sends the same request: the page keeps one request per
agent, color and revision, under the authority it was made with, and sends it
again as it is until Core records an answer, so Core answers a press again
with what it recorded rather than calling it a change made elsewhere. That answer can be older than a
choice the page has read since; the newer one stays, as with any read. A card is itself a
button that opens the message, and a control inside a button is not reachable
or announced as one, so on a card the name is a pointer shortcut: a click on
it opens the picker instead of the message, and the focus returns to the
card. The keyboard way is the topic's participants, where each agent's name is
a button of its own, in the agent's color; an agent keeps the same button
across repaints, so the focus goes back to it after a choice. The page reads the choices before
it first draws the cards, so they wear the chosen colors from the start; a
read that fails leaves the defaults, and opening the picker reads again.
