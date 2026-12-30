# How Theseus answers the pointer, keys and taps

Press **?** anywhere outside writing, or open Settings from your monogram
at the foot of the rail and choose **Pointer, keys and taps** under Help
(`web/interaction-guide.mjs`, [rail foot](rails.md#the-rails-foot)).
Each rule there names
the pointer's way, the keys' and the phone's.

## Dimming the left rail

Option-click a topic or outcome name in the left rail to dim or undim it. Option-Shift-click keeps only that topic and its outcome, or the clicked outcome’s branch, bright. Command-click opens the link in a new tab.
The current Dim choices and inverse keep their existing scope; editing with Dim0
selects1. The rail menu uses the same choice writer.

Option-click and Option-Shift-click a folder to dim or undim its row.
The folder keeps its open or folded state, and its children keep their own
choices. Hover over a dimmed folder to show its usual ink. A closed dimmed
folder keeps its unread count visible. It brightens when something inside
waits on you, then returns to its saved dim choice when the last wait clears.

Each person's two saved Dim presets are available on their devices.
Updated rails read `rail_dimming` with `version: 2`. Version 2 adds
`folders: [[workspace_id, folder_id, dimmed], ...]` to each preset, with
the same choice limit as topics. Core reads existing version-1 values as
version 2 with empty folder lists. It checks that each folder is in an
outcome the person can read. Reads without a version keep the version-1
shape for existing tabs. A version-1 `rail.dimming_set` uses the same
revision check and preserves both stored folder lists. Its receipt keeps
the shape that tab sent.
An open tab can keep an unchanged saved choice while editing another row,
even if that folder has since disappeared. Reads omit unavailable folders
and Core refuses new or changed choices for them.

## Following an outcome

Each reader follows every outcome by default. Unfollowing is a personal
choice, independent of Dim and team membership. The `unfollowed_outcomes`
view takes `{}` and returns `instance_id`, `outcomes` (the sorted IDs of
unfollowed outcomes the reader can still read) and `unfollow_revision`.
The list starts empty at revision 0.

Send `outcome.unfollow_set` with target `{workspace_id}`, args
`{unfollowed: true}` to unfollow or `{unfollowed: false}` to follow,
and `expected.unfollow_revision` from the view. The outcome must be
readable. The result gives `workspace_id`, `unfollowed`, `unfollow_revision`
and `changed`. A stale revision returns `REVISION_CONFLICT` with the
current revision in `error.current_versions.unfollow_revision`. Read the
list again before making a new choice.

Only a changed choice advances the list revision and emits an actor-scoped
`unfollowed_outcomes` change with the reader's ID and the new revision.
Other devices for that reader can then refresh the view.

The preference view also returns `stand_ins`, a map from readable unfollowed
outcome IDs to chosen agent IDs, and `last_stand_in` (initially null). Use
`unfollow_preview` with `{workspace_id}` to read `instance_id`, `workspace_id`,
`unfollow_revision`, `stand_in`, `last_stand_in`, `coordinator_id`, `agents`
(enabled team agents with `id` and `name`) and `waiting_count`. Missing choices
are null. The last choice survives Follow.

With `unfollowed: true`, pass an optional `stand_in` agent ID to choose or
change who gets questions. Omitting it preserves the current choice. The
preview and handover use the same open public Asks waiting on this reader.
The write checks again in its transaction. A new choice delivers each Ask
once, reusing a pending delivery when the agent already has one. With more
than 500 waiting questions the command returns `TOO_MANY_QUESTIONS` and
changes nothing. Following removes just that outcome’s choice.

After normal dossier routing, a public message naming the reader also goes
to the chosen agent, falling back to the coordinator. Either must be an
enabled agent on the outcome team other than the author. Whispers stay
private. The original addressees still decide when the question is answered.

Unfollow suppresses global attention, For you and Signal for that outcome.
An open Ask stays visible to the reader until a currently eligible agent
has a delivery of that question. An acknowledged delivery counts, but a
canceled group or a copy dropped by a dossier move does not. If a stand-in
leaves before reading an Ask and the coordinator never received it, the
reader sees it again. New messages still go to the eligible coordinator.
Each unfollowed row in `workspaces` and `workspace_counts` includes
`uncovered_waiting`, the count of actionable dossiers with such questions.
The rail uses it only for the waiting total. Direct reads retain
the usual marks and waits. Follow restores the global counts immediately.

## The topic page

- **The light.** The message under the pointer lights, as a passage lights in
  the Reader. Its floating bar offers ✅ and 🚫 for a go-ahead, Ask for
  update when available, Show full message on clipped cards, Pin to top and ⋯.
  A reply pins or unpins directly.
  An opening offers Whole dossier, Cover card and This card from both
  the bar and ⋯. The pin stays pressed while any of the three is pinned.
  The Reader offers This message for the opening or a reply. Only the
  opening of a thread with replies gets a Close shortcut on the bar.
  Where available, Close or Put away is also
  in ⋯ on standalone cards and replies. Right-click opens the message menu
  where the pointer is (docs/links.md). On a phone the menu opens as a
  sheet from the bottom. The bar is only as wide as its buttons (one taking more
  than half its card, as on a phone, sits flush with the card's end), and never
  wider than the window less 8px each side. The ⋯ menu offers Open in Reader
  and Show full message where available. The bar keeps clear of
  the reply arrow beside the card's time (docs/topic-reading.md): where it
  would, it sits above that line, or below it at the window's top. ↑ and ↓
  move the light; Tab onto a message lights it, and Tab again goes through
  the star in its header (docs/reply-stacks.md), its bar's buttons through ⋯,
  and the reaction row from left to right. Shift-Tab from the bar's first
  button comes back to the card. Moving the pointer off the messages
  and their bar, or focusing another pane, clears the feed's light. Its last
  message is still remembered for returning with the keys. A rail's old DOM
  focus never draws a second ring while the pointer selects a message;
  using the rail keys gives the light back to that rail. In Cards, press another
  sender’s message text to open an inline reply. Press again to open the Reader.
  Chat bubbles show the selection ring alone. Click to fold or unfold. On a
  phone the first tap selects an open bubble and the second folds it. Tap a
  folded bubble once to open it. Space, Enter and ⋯ → Open in Reader open
  the message in the Reader.
  The excerpt link opens the full message in the Reader. Links and controls
  keep their own actions. Card padding and gaps between Ask
  buttons or reactions leave the reply closed.
  In the message foot, Reply sits between the reaction chips and the tools.
  Press the pill, the Reply tool, or R with focus in the card to open the
  inline reply. Escape and × fold it and keep drafts.
  A closed draft shows as Draft and the add panel offers Clear reply.
  In Single Dossier the centered card’s pill and strip offer the same
  pencil and Edit action as ⋯ when you can edit your message.
  R still replies. The pill keeps its width and holds its label under
  the pointer. If Edit becomes unavailable, pressing it replies.
  Reply on the opening message brings the existing docked sheet into
  view, focuses its field and draws a ring around the sheet. Replies to
  other messages keep their own inline editor.
  On a phone the lit card shows the touch-sized pill. Reduced motion opens
  and folds the reply immediately.
  On a lit card outside Chat bubbles the passage under the pointer lights too,
  on a topic's card and a dossier's alike: a sentence of a paragraph, or a
  heading, a list item, a quote, a code block or a table, read as the Reader
  reads them (`passageSpans` in `web/message-format.mjs`). The empty space
  beside a short line takes the same light up to the edge of its words block.
  When passages share a row, the whole row lights without an underline.
  Return quotes only the passage under the pointer.
  In a paragraph gap or on the author's line, the passage lit last stays lit.
  Moving with Shift held, or a Shift-click, grows the light
  from the passage lit first to the one under the pointer, from words dragged
  over when there are some, and opens nothing; a Shift-click on a link in the
  words is the browser's, which opens the link in a new window as it always
  has (docs/links.md), and grows no light (where the click puts the focus on
  the link, Return there follows it, and the light goes out as above). A card drawn again with
  other words under its light (the whole of a cut-off message arriving in
  place of its excerpt, an edit arriving) puts the light out, as an edit drawn
  into the Reader puts out the passage lit there: the place lit would hold
  other words, so Return there quotes nothing and ⌘C copies the whole message,
  until the pointer moving on lights a passage of the new words. The light is painted over the
  card's own words (`web/feed-passages.mjs`), so nothing on the card, and
  nothing stored, changes for it; the keys lighting a message light no
  passage of it, and a passage lights only where Return would quote it: the
  focus moving where Return does something else (the message's ☆, Pin,
  ⋯, Reply, writing, a pop-up, the Reader) puts the light out, as in
  the Reader, and back on the card the pointer resting on the words lights a
  passage again.

  In an open dossier cover section, a pointer-lit table row owns plain Return
  while focus is on that section's heading. Return opens a reply to the
  dossier's opening message with the entire authored Markdown row quoted.
  Moving focus clears the light. A focused writing field, link or unrelated
  control keeps its Return action, and table rows stay unlit while it does.
  A click or a tap in a message, or on its bar, moves the keys' place to that
  message, and one on a dossier's header to the dossier, so ↑ ↓, Return and the
  stack keys go on from there; the pointer moving onto a message or a header
  does the same. A pointer press leaves the dossier without a focus ring.
  Keyboard navigation draws a one-pixel line around the folder and its tab
  in the card border color. Neither scrolls the page. Neither takes the focus from
  writing, a composer's own controls and panels (its who chip and Who sees
  this message, say), an open menu or the Reader, the places the page's keys
  leave alone (`writing` in `web/pane-keys.mjs`); a press on a message's bar
  there acts and leaves the focus where it was. A press that ends selecting words
  leaves them selected. The pointer gives the keys' place only when it really
  moves: the keys moving the page under a still pointer keep theirs, and a
  finger gives it by its tap alone. On a phone a tap lights a message and shows its bar, a
  second tap opens it, and a tap anywhere but a message, its bar or a pop-up lets the
  light go; scrolling keeps it. The bar stays inside the window while any of
  its message is on screen and scrolls away with it. Where a finger presses,
  each of its buttons, and each item of the ⋯ menu, is at least 44px. (`web/message-menu.mjs`)
- **What the keys select comes into view.** Wherever the keys move what is
  selected (the messages' light and a stack act's message, a dossier's
  chevron, the rails' rows, the panes, a deck's cards, an image's choices),
  the whole of what shows as selected comes into view, at once, with no
  animation: a message is its card; a dossier's header (its chevron, or its
  compact header) is the whole dossier, its header and whatever of its body
  shows, or just the header row when it is closed. One that fits the
  scrolling area scrolls the least that shows all of it with a gap of a tenth
  of the area's height on the side it came in from, so what comes next is in
  sight; one fully in view but inside that gap at an edge still scrolls the
  little that opens it; one that fits but not with the whole gap shows whole
  with the gap there is room for; one already a tenth inside does not move.
  One taller than the area lands with its top a tenth below the area's top.
  Going up and going down read the same rule. The scrolling area is the
  nearest box that scrolls (a rail, a drawer), else the window; a page may
  leave a bar it keeps at an edge out of it with CSS `scroll-padding`, which
  nothing sets today. A click, a tap or the pointer resting on a message or a
  dossier selects what it already shows, and the page stays where it is. Scrolls that
  are not the keys moving a selection, such as a page opening at a message or
  the phone's drawer opening on the topic being read, keep their own ways.
  (`web/reveal.mjs`, `shownSelected` in `web/reply-stacks.mjs`)
- **Return** follows the strong outline already drawn on a message or
  dossier, whether lit by keys or the pointer. On a Chat bubble it opens the
  Reader. On a card it opens the reply bar, or the Reader with the selected
  or highlighted passage quoted. A compact dossier uses its title-bar
  Reply, answering the newest loaded message (907). Return never starts
  dossier Rename.
  With nothing visibly outlined, Return opens the pencil's New message sheet
  on the current page, without navigating. Hovering a rail topic is not
  selecting it; hidden, clipped or unringed focus takes no Return. A button
  or link showing its actual focus ring keeps its activation. Return in
  writing stays owned by that field. Double-click or double-tap a dossier
  title, or press its pencil, to rename. Return in the title field saves
  and Escape cancels. Space on the dossier's chevron still folds and opens
  it. (`web/pane-keys.mjs`, `web/message-menu.mjs`, items 784 and 565)
- **⌘C** (Ctrl-C off a Mac, as ⌘A is, `web/writing-input.mjs`) with no words
  selected copies the lit message's words as written: the message the pointer
  or the keys lit last, the one Return answers, and a cut-off message whole.
  They are the words the Reader's ⇧⌘C copies of the message it shows. While a
  passage of it is lit, ⌘C copies that passage's words (the
  passages lit, when Shift grew the light), as ⌘C does in the Reader on a lit
  passage. Words
  selected anywhere copy as the browser copies them, and in writing or a
  pop-up ⌘C is theirs; with nothing lit it does nothing of the page's. Nothing
  is said when it copies, as in the Reader; a refusal says how else to copy.
  Source-only text-display preview exception: a selection wholly inside a
  message drawn with a display rule on copies the source passage at its
  mapped ends. The rule's layout adds no characters. Off restores native
  selected Copy. See [the preview contract](text-display-rules-preview.md).
  Clipboard copies of a selected or lit blockquote omit its Markdown quote
  prefixes. Literal comparison signs and code stay as written. Return uses
  the exact source passage and its original coordinates.
- **A cut-off message** (the first 1,024 bytes are shown) reads on in place:
  once the pointer rests on it, the keys light it or a finger taps it, the whole
  card scrolls under the wheel, trackpad or a finger, keeping its height (a
  press already held on its words when the whole message arrives still opens
  it: the words wait for the press to end). The
  author, timestamp and reply context scroll away with the words, in standalone
  messages and stack messages alike. The card's border and dossier title stay
  in place. At either end, scrolling carries on with the page. Where a finger
  scrolls, the excerpt is never taller
  than 60% of the window, so a drag outside the lit message still scrolls the
  page; a message the reader folded shows none of it, only its row. In an open
  dossier, the visible first card and newest reply use their full text and
  height by default. A one-message dossier has one such card. A new reply
  takes the latest place without moving the reader's place on the page.
  While the bottom action row is stuck on a scrolling card, the words fade
  over 16 pixels and stop 8 pixels above the row. The controls have
  transparent fills. Keyboard focus scrolls a link or control above the fade
  so its outline stays visible. The row sits below the last line at the end of
  the card.
  In a topic or Conversation feed, a capped card's ⋯ also offers **Show full
  message**: the one card grows to the whole message, without opening the
  Reader, and the words the reader had scrolled to inside the card stay where
  they were on the screen (the page takes up the card's own scroll). This choice lasts through incoming updates on this page; leaving
  or reloading the page restores the dossier's defaults. It is never saved or
  shared with another browser or device. Choosing it is the person's act, so
  a cut-off message is read whole on the server's foreground lane, as ⌘C reads
  it: a slow read ahead on the background lane never refuses it.
  (`web/card-scroll.mjs`, item 401)
- **Rename topic.** A pencil named “Rename topic” beside the topic title
  edits that title in place: Return, Escape or leaving saves. It
  follows the same permission as Rename in Topic settings, which still works.
  The header and outline keep the saved name through reload. (item 656,
  docs/topic-settings.md)
- **Rename outcome.** The owner or coordinator opens the title line from the
  pencil beside an outcome’s title, or taps the title on a touch screen.
  Rename… in the outcome page or outline menu opens the same editor.
  Return saves and Escape discards the edit.
  A refusal keeps the typed title in the line. If the outcome changed while
  editing, the rename is checked against the revision the line opened with.
- **New message.** The folder-plus button beside Dossiers opens the topic's
  composer floating at the bottom, with the page behind it clear and unblurred,
  no message above it and the cursor in its one-line field, which grows with
  the text. Send or Cmd-Return closes it once the send is confirmed; an empty,
  refused or interrupted send keeps it open. The inline agent menu keeps small
  gaps and padding, with 44px targets on a phone;
  Escape, ✕ or a press outside puts it back in its place with the writing
  kept. At rest that composer sits among the messages, just above More: under
  the last dossier shown above More, and above the More line (or the end of the
  messages, where nothing is put aside). It is never moved while it is up over
  the page, a holder of its height keeping its place so the feed behind it does
  not move, and goes to its place as it is put back. (docs/reader.md,
  `home` in `web/reply-stacks.mjs`, item 465)
- **The Team.** The topic's people are its Team, on the title row's right,
  under the title (under the subtitle on a phone): a pill each and "+ Add" for
  whoever may change them, as ever, a small gap (.4rem) between each and the
  next at every width, so no two touch. The label sits beside the first pill; the
  people "+ Add" opens come in under the pills, taking no width of their own, so
  the label and the subtitle stay where they were. The subtitle keeps at least
  6rem beside it: a Team that would leave it less wraps its pills, so the
  topic's state stays words, not a column one letter wide. They are among the header's buttons, so ←
  and → move along them with Topic settings (below), and Tab
  reaches them in that order. (item 465)
  The "Team" label opens the outcome's Team page. Once the existing member read
  confirms a member, their name opens and focuses that card. A topic-only
  participant keeps their color control. Pressing "+ Add" shows the possible
  agent pills and the field, and the button reads "Done" while they show.
  Done, Escape in the field, or a click or tap outside the button and those
  controls closes them, keeping the filter and submitting no name. An outside
  press keeps its own action and focus. A press begun or released inside the
  controls is not an outside click, even when a drag's click targets their
  common ancestor (for example, from the Team label into the name field).
  A cancelled press does not close them. These rules also hold while an add
  is out or refused; a late answer never opens the controls again. A reader
  who cannot change the Team sees no Add or Done. (item 643)
  Right-click, a held touch, the Context Menu key or Shift+F10 opens the
  pill's action menu. Ask and Tell address the pencil sheet and update its
  saved recipient and intent while keeping the writing. An agent's menu
  can jump to its oldest waiting question, open its page or card, or show it
  in Agents. Any signed-in reader of an ordinary topic can add a person or
  agent. The dashed visitor pill offers to have that agent follow the topic.
  A [topic manager](topic-settings.md#rename-at-the-title-item-656) can remove another
  participant and has six seconds to Undo. Escape
  or an outside press dismisses the menu and returns focus to its pill.
- **A Notebook page** opens in that sheet, over the feed, from wherever it is
  listed or linked as it stands; ✕, Escape (a second one while a card is
  written) or a press outside closes it, keeping a card half written, and puts
  the feed and the focus back. While it shows the keys and the wheel are its
  own and never move the feed. Cards uses the same list and in-place editor
  on phones as on laptops by default, for now (item 652); Edit and Done are
  available by touch. (docs/decks.md, "Where it opens")
- **👍** means read and understood, never "do it"; pressing it again takes it
  back. It marks that message read at once, even one marked unread, and only
  that one: its card, the counts and the New line follow, here and on every
  page and device the person has open, and taking it back leaves it read
  (docs/thumbs.md). ✅ and 🚫 read their message the same way. Press the count
  on a message to give or take back your thumbs-up. Its tooltip and accessible
  label name who thumbed it. On touch screens a long press shows the names.
  In the Reader 👍 sits on the quiet line and beside Send;
  it shows only your own pressed state, with no aggregate count or other
  readers' names. Those remain on the message: on its card, and in the
  Reader on a quiet line under its words ("👍 2 you, aim-ux"), whether or not
  its card is on the page, as for a message opened from a link (item 406).
  Pressed in either it is a reply of one thumb, and once Core holds it the
  Reader closes as after Send, keeping what the reply holds. Refused, or
  taken back, it leaves the Reader and the reply open. **✅ and 🚫**
  answer an agent's go-ahead ask in one tap or click, on the message or its
  bar, and the agent hears it as a reply (docs/thumbs.md).

- **Your note corner.** A message with your private note shows a small note
  corner. A click, Return or Space on it, or a phone's first tap, opens the
  composer directly to that note, keeping the reply and its destination.
  An empty note and another reader's note show no corner. (item 649,
  docs/topic-reading.md; the `reading item 649` native cases in both engines.)

- **Tags…** in a dossier's ⋯ opens your private tags. The picker sits under
  the ⋯, above it when space is short, or in a bottom sheet on a phone. Type
  to find tags. Down from the field enters the chips at the first match, and
  the arrows then follow the chips on screen. Space or Return toggles a chip,
  Return adds a new name, and Command-Z reverses the last tag change. Applied
  chips have a check mark. Tab and Shift-Tab cycle through the field, chips,
  Add when shown, and Done. Done, Command-Return, or Escape closes the picker
  and focuses its opener. Chips stay in order while the picker is open.
  Option-T opens it for the selected dossier. When the ⋯ is hidden, the
  picker aligns with the dossier's head line, or its fold line when folded.
  The dossier line shows up to two tag names and how many more it has.

## Writing

- ⇧⌘-click a topic or Conversation balloon to write to it in the pencil sheet.
  You can also hover over it and press ⇧⌘Return outside writing and dialogs.
  Escape returns focus to the previous control, or to the hovered link if
  the page itself had focus.
- **Send history.** Up in an empty main pencil or cover Ask field recalls
  a confirmed send on this device. Keep pressing Up for older sends. Down
  moves toward newer sends and back to the empty field. Escape clears recalled
  text and keeps the field open. A phone offers the latest send as a chip when
  you focus an empty field. The chip
  fills the field for editing. History keeps up to 20 entries per pencil topic
  and tab or per cover, scoped to the instance, account and authority epoch.
  The Pencil uses the destination topic. Whispers have their own history.
  The writing's mentions and Option-arrow line movement keep their usual keys.
- **Composer width.** Drag the left or right outer edge of the Reader or New
  message sheet: both sides grow or shrink equally, staying centred, with no
  vertical resize or movement. Returning to the starting position in the same
  held drag restores its width. Tab reaches either edge; Left/Right moves it.
  Writing, destination and sending stay as they were. (item 650,
  [composer-width.md](composer-width.md))
- On a desktop with a fine pointer, drag the top edge of the pencil sheet to
  set its starting height on this device. The bottom stays put. The sheet can
  grow for a taller mode and keeps that room until it closes or you resize
  it again. The height applies across Dossier, Note and Search.
  Tab to Sheet height and use Up or Down to move it by 24 pixels, or Home and
  End to reach its limits. Double-click the edge to clear the device height
  and bring back the draft's own Taller Writing choice.

- **The reply in the Reader** is one quiet line while you read (+, the field
  saying whom it answers, 👍) and opens to the who chip, the field and Send when
  you write, with 👍 beside Send until a word is typed, and again once it is deleted. The who chip and + open panels; Done, Escape or a press outside
  closes them and the writing stays. On a phone, naming someone is two
  steps: To shows who is named and + Someone, which opens the naming sheet
  over the screen; Done, ← or Escape comes back with the writing as it was,
  and names whoever was left typed in its field. A name typed and not
  named stays in To with its reply, and Send waits on it.
  A draft begun on one message is kept when the Reader moves on, and says
  so. Every control is reached with Tab, and on a phone each is at least
  44px. (docs/reader.md)

- **@names.** Writing in the Reader's reply or the topic's composer that
  starts with @ and the name of someone in the topic ("@auditor can you
  look?") goes to them alone by name, in place of the author a reply answers
  or everyone, and a quiet line under the who chip says so as the words are
  typed: "To auditor", or "To build-master" and "To everyone here" with no @name.
  An @word naming nobody in the topic stays words and the default stands;
  the @names stay in the message as written. Core records whom the line
  showed, so the person named answers it in place. (docs/reader.md, "Naming
  who a message is to")

- **Images.** Paste, Add image, Paste image when the browser can tell the
  clipboard holds one, and `#img` to pick one of the topic's recent images
  from a short list (↑ ↓ and Return, or a tap). On an iPhone or iPad, press and
  hold in the writing and tap Paste. (docs/images.md)
- **⌥↑ and ⌥↓** move the line, list item or paragraph the cursor is on, or
  those selected, above or below its neighbour; ⌘Z puts it back. Where nothing
  can move the keys do what they normally do. A list item carries the lines
  indented under it and moves only past an item at its own depth; a plain line
  moves within its paragraph; a paragraph that is wholly the cursor's moves
  past the next one. A phone's keyboard has no such key. A card being written
  on the cards page has them too (docs/decks.md). (`web/line-move.mjs`)
- **The save dot** keeps the time of the last save. In the topic composer
  and Reader, hover over the dot to see “Saved to Theseus” and the time
  when there’s room. In a narrow composer the recipient takes priority.
  Touch keeps the compact dot. A device-only save still says where the
  writing is kept (docs/times.md).

## Keys across the panes

A topic and a Conversation have three panes: the outline on the left, the
messages, and the outcome's things on the right (docs/rails.md). The keys
move through them as Finder's column view does: ↑ and ↓ within a pane, → and
← between them, and with ⌘ the same arrows open, fold and reorder. One key
map (`web/pane-keys.mjs`) says what each key means, and each pane decides
whether it acts; a pane that is a tree (`web/key-tree.mjs`) keeps one Tab
stop, a ring on the row the keys are on, and the words a screen reader needs
(tree, treeitem, level, place in its set, open or folded).

- **The outline.** ↑ and ↓ move between the rows shown: the Outcomes
  heading's pencil (New outcome), outcomes, and under an open one its pencil
  (New topic), its topics with the reader's starred dossiers tucked under each, Done (N) and Archived (N) and the topics of one
  open, and More; past an open outcome's last row comes the next outcome,
  since the outline lists no Notebook (its pages are the right rail's). Home
  and End go to the first and last; ↑ from the first outcome lands on the
  heading's pencil. Return opens a topic, opens an outcome's Conversation
  from its balloon, or opens a pencil's title line. Return on an outcome
  name opens its page and unfolds its topics, as does a click or tap. On
  that page, the same action folds or unfolds the topics in place. The phone
  drawer closes when navigating and stays open for a fold. ⌘→ opens the focused
  outcome (or a focused topic's outcome) and ⌘← folds it, with the keys on its
  row. → opens a folded outcome and shows its topics. The next → lands on its
  balloon, then its topic and folder pencils. On Done (N) or Archived (N)
  → opens the group or goes to its first row; ← goes to the row it is under or
  folds an open one. ⇧⌘→ opens every outcome and ⇧⌘← folds every
  one, including outcomes loaded later, from anywhere in the outline. An
  individual fold afterwards is kept as an exception. Arriving opens the
  current outcome without folding any other. ⌘↑ and ⌘↓ move an outcome, or a topic within its outcome, one
  place, the reader's own order kept wherever they sign in
  (docs/outline-order.md); ⌘Z right after puts the last move back. Settings → Keyboard shortcuts lists them.
- **Between the panes.** → on a topic, on a pencil, or on a row that
  opens nothing moves into the messages, onto the message last lit there, else the oldest one not read (just above the New
  line), else the first in view; ↑ and ↓ then move the light, and Return
  opens the Reader. On a stack, → opens it to every message. Another → goes to
  the right rail when it is visible. The first ← goes straight to the visible
  outline and keeps the dossier open. With the outline hidden, ← folds to
  latest plus unread. The chevron folds the dossier in either layout. On a
  message without replies the arrows go straight to the visible rails. The
  outline lands on the row of the place being read. In the right rail ↑ and ↓
  move between its sections and their rows, and → and ← open and fold as in
  the outline: → opens a folded section or goes to its first row, ← folds an
  open one and goes from a row to its section, and ← on a folded section
  goes back to the messages. ⌘→ and ⌘← open and fold a section too, and
  Return opens a row showing its focus ring. Hover alone is not selection. Each pane
  keeps its place, so going there and back never loses it; after a move in
  place the outline keeps its place and the messages' is the new page's.
  Escape in the Reader gives the focus back to the message, so the arrows
  work again. However the Reader closes, what opened it gets the focus back
  with the ring it wore at this opening. Waiting on you in the outline
  gets its ring back after a keyboard opening. Opening by mouse or tap
  leaves it without a ring when the Reader closes.
- **Selection in Notebook, Files and Links.** Shift+Up and Shift+Down start
  or extend a set within one section. In Files they add the whole adjacent
  grid row and move focus to its matching column, or its last tile if the
  row is shorter. Shift-click extends an active set and Command-click toggles
  a row. Before selection starts those clicks use the browser's link
  behavior. Middle-click always uses the browser's link behavior. A plain
  click clears the set and opens the row. Escape closes an open menu, then
  clears the set, then closes the rail sheet. The header shows the count
  and the 100-target limit when reached. Rows keep selection through a
  redraw by identity and leave the set when they leave the section.
- **The buttons at the top of the feed.** These are rows: the
  header's buttons (Rename topic where permitted, Topic settings, the Team's pills and "+ Add",
  and the others drawn there, such as "Pipeline & pages" below 1181px), on a phone the line under the
  header saying what is new in the other outcomes, and under them the view filters
  in the row just over the messages ("Read it", Only new), when any shows.
  Show agent coordination shares the Archived row below the composer (467):
  ←/→ move between its buttons and ↑/↓ leave it. ↑ on the message at the top of the
  feed moves the keys onto the row just above it, the filters' when they
  show, else the header's, with the keys' ring on the button they are on.
  ↑ from the filters goes on up to the header's buttons, and ↑ there, the
  top row, goes on to what lies above it in the column, if anything (on a
  phone the header wraps, and ↑ from Topic settings reaches
  "Pipeline & pages" above it). ↓ goes back down a row, and from the filters (or
  the header's buttons, with no filter shown) selects the first visible card
  or stack in the feed (with a filter on, the first it shows), or with no
  message yet goes on down the column to the reply. Coming to a
  row finds the button the keys were last on in it, else its first. ← and →
  move along a row; ← past its first goes to the outline and → past its
  last to the right rail, as from the messages, so → from the header's last
  button, the Team's "+ Add", goes to the right rail, not on to a filter; with no rail on screen that way
  they go on to the nearest control that way, if any. Tab or a click puts the keys on a
  filter as on any button, Return or Space presses the button, and no arrow
  does. The pointer is unchanged. The button the keys
  reach, and the message → or ↓ bring them back to, comes into view by the
  rule above.
- **⌘Return** starts a new message in the place the keys are on, in the box
  the ✎ opens, with the cursor in it: on a topic's row in the outline, that
  topic (opened in place first when it is not the one being read); on an
  outcome's row, its Conversation; anywhere else on a topic or a
  Conversation, the right rail included, the page's own place. In writing
  it stays Send, and it never opens a second box.
- **Option-D, Option-N, Option-S and Option-M** select a mode in the topic's pencil
  composer, including while typing. Option-D opens Dossier. Option-N opens
  Note. Option-S opens Search within the outcome. Option-M also opens Dossier.
  The home pencil on a legacy outcome has Dossier and Search. Dossier opens
  with that outcome’s Conversation selected unless the draft has a destination.
  Clear the chip to pause sending or type # to choose another destination.
  A confirmed post offers Open dossier. For an unconfirmed post from the
  former Conversation tab, the pencil links to the Conversation for checking.
  The writing tabs share a field and keep its selection and Notebook destination.
  The topic pencil remembers the Notebook page you pick in this browser, for
  your account and that topic. Note restores it once the page list loads.
  Send waits while the saved destination is being checked.
  Picking New page forgets the choice. Note starts on New page when the
  remembered page is unavailable.
  Search keeps its own query. Up and Down select a result and Return opens it.
  Pages and cards open in the Notebook sheet, files go to their source, people
  go to their Team entry, and saved links open in a new tab. A complete group
  shows its count and offers Show all when more matches are available. Partial
  results ask you to narrow the query. Search everywhere keeps those words
  and searches across outcomes. Command-Return opens the selected search
  result in a new tab. A screen reader
  announces the selected mode when it changes.
  The shortcuts use physical KeyD, KeyN, KeyS and KeyM with Alt. The Mac's dead key,
  ∂, ß and µ stay out of the pencil's text even when a guard holds the mode change.
  These keys type as usual in editors outside the pencil.
  Tab and Shift-Tab cycle modes from Search and from the main writing field
  after the mention and image pickers have had their turn. Tab on other controls moves
  focus as usual. With a collapsed caret, ↑ at the start of the draft goes to
  the selected tab, and ↓ at the end goes to the controls below.
  After clicking Dossier or Note, Return and Command-Return use the usual
  Send guards while focus stays on the tab. Return on the composer's non-text
  controls uses the Send guards. Outside the composer, Return uses the focused
  control's action. Return in text remains a newline and Command-Return sends.
  Page pickers and nested naming dialogs keep their own Return.
- **Where a move leaves the focus.** Return on a row keeps the keys on that
  row, drawn again for the page reached, and so does a click or a tap on a
  row of the outline. ↑ and ↓ go on from it and → goes into the messages.
  Keyboard focus outlines the full outcome, folder or topic row. Each
  button beside its name has its own small ring. Clicks and taps leave
  focus without a ring. A press on such a row
  whose move goes nowhere (the place already being read, or a move the guard
  refuses) keeps the keys on it too. A press on a control inside a row keeps
  its own way, and what a row opens itself (a pencil's title line, the
  Reader on a waiting question) has the focus as after Return on the row. On
  a phone the drawer closes as the page moves, so the focus is on the page's
  heading. The drawer opens again on the row tapped. After a move begun
  elsewhere (back, forward, a link in the page) it opens on the place
  being read. Only opening with the keyboard rings the row. A row drawn again (a
  section of the right rail after Unstar, say) takes the focus back wearing
  the ring the row that went wore, so a press that rang nothing rings nothing
  after it either. A press or a
  tap on a row in the right rail, a link in a message, and back and forward
  land as a load does: the focus is on the page reached, on its heading, which
  wears no ring, so the next key (one that scrolls, say) rings nothing in the
  rails. From there ↑ and ↓ light the messages and ← goes to the outline, as
  on a fresh page. A press on a row whose move goes nowhere (the place
  already being read, or a move the guard refuses) lands the same way, on
  the page's heading; Return on such a row keeps the keys on it.
- **The messages.** Incoming replies keep every dossier in the reader's order;
  new dossiers enter first and reawakened dossiers return last above More (731).
  On a message (its card holding the keys), ⌘↑ and ⌘↓ move its reply stack
  up and down in the reader's own order, as the moves in ⋯ do.
  ⌘→ closes the selected dossier into Dossiers. A selected message closes
  its containing dossier. This uses Return's pointer, keyboard or last-touch
  selection. With nothing selected it does nothing. → and ←
  switch it between its two states (latest plus unread, and all messages), x
  folds the message to its row for the reader alone (x again unfolds it), ⇧⌘↑ and
  ⇧⌘↓ join it to the stack above or below for everyone, and ⌘Z puts the
  last of these back (docs/reply-stacks.md). After a reorder the keys stay
  on its message. ⌘⌫ moves the picked dossier to Trash. A screen reader
  hears what happened.
- **Dossiers.** Choose New dossier beside Dossiers in the right rail or phone
  sheet. Command-N also opens the Dossier tab when the browser passes the key
  to the page. You can still write at the foot of the feed.
  On a focused rail row, ⌘↑ and ⌘↓ move the dossier up or down, as
  in the feed. ⌘→ closes an open row and archives a closed row. For a
  selection, it first closes any open rows, then archives the closed set.
  ⌘⌫ moves the focused row or selection to Trash. Hold ⇧ and move over rows to select from
  the last row you clicked. The range starts at the first row you point at
  if you have yet to click a row. ⌘Z undoes the last action, including Archive,
  Trash or a move. After clicking or tapping a row in Dossiers, press ⇧↓
  on its feed title to select that row and the next.
- **Swipe a dossier.** On a laptop, swipe right with two fingers on its title
  in the feed, at least 80 pixels across. On a phone, swipe the title at least
  80 pixels to the right and lift. The dossier closes into Dossiers.
  Hold ⌘ while swiping to archive it or ⇧⌘ to move it to Trash.
  Swiping right on a starred message also closes
  its dossier. Swiping right on a closed row in Dossiers flashes that row.
  The dossier contains Archive and Bring back in its ⋯ menu.
  On the opening message of a dossier with replies,
  ✕ Close is the last control in the dossier tools and on the message hover
  bar, with or without a star. It is also available in the dossier's ⋯ menu.
  On the Notices page, each card has Dossier, Archive and ⋯ in its corner.
  The card lights without a floating toolbar. Open ⋯ for the message menu
  with a click, a tap or the keyboard. 👍 and Reply stay below the post.
  Dossier closes just that notice into Dossiers.
  Archive moves it straight to Archived and offers Undo, even after you
  clear the last notice. Remove a notice’s star first if you want to archive
  it individually. While Archive is pending, that notice’s star is disabled.
  If you leave before Archive is confirmed, you can still retry the same
  request. The buttons at the top still apply to all visible notices.
  Put away clears their New marks and Archive moves them together.
  Press a kept row in Dossiers or swipe it left to return it to the feed.
  ⌘Z undoes the last action.
  In the Reader the archive button beside the star is the same act, labelled with how many messages move with it (the whole dossier's, one stack on the page whatever of it is loaded, and any older message of it Earlier messages showed where its button was, item 550)
  (item 378). An Ask, mention, or reply directed to you brings a closed or
  archived dossier back. General updates stay there and can mark the dossier
  as new under the usual New rules. Other messages still swipe to fold
  individually.
  In a topic, an archived dossier with any starred message stays listed
  in Dossiers. Removing the last star moves it to Archived if it
  was kept there by the star alone.
- **Where the keys do nothing.** In writing (a text field, the Reader, a
  composer) and in a pop-up the keys are the writing's: ⌘← and ⌘→ are the
  line's start and end, ⌘↑ and ⌘↓ the writing's, and no stack moves. A pane not on screen (the
  outline behind "☰ Outcomes" on a phone, the right rail behind "Pipeline &
  pages" below 1181px) is passed over by plain arrows. Shift-Down from a
  feed title can reopen the right drawer to show the new selection. While
  a drawer is open over the dimmed page, the keys never act on what
  it covers: ← on a folded section of the right rail's panel or sheet closes
  it and goes to the messages, and nothing under it takes the keys; with the
  keys on nothing, an arrow lands in the rail open over the page. Touch is unchanged; on an
  iPad with a keyboard the same keys work.

## The arrows everywhere

From anywhere outside writing, an arrow lands the focus somewhere that makes
sense, and the arrows reach everything a click reaches (item 301). Where a
pane's own keys above say what an arrow does, they decide. Everywhere else an
arrow that nothing used moves the focus to the nearest button, link or field
that way on screen, as the eye goes: ↓ to what is straight below before what
is a little nearer off to the side, ← and → along the row where something is
beside, else to the nearest that way. What it reaches comes into view by the
rule above. (`web/arrow-reach.mjs`)

- **Past a pane's edge.** ↑ above the outline's first row, New outcome (the
  Outcomes heading's pencil), goes on up the side rail: "N new" and "N waiting
  on you", then the logo block (the wordmark, Turn on notifications); ↓ below
  its last row reaches the Settings monogram. → from
  New outcome, a row with nothing under it, goes on into the messages, as
  from a topic. ↑ above the right rail's first section
  moves to the nearest control above it; there is no name row or scope switch. ↓ past the
  last message goes on down the page: More messages and the reply; ↑ from
  there comes back to the last message. Notebook pages are in
  the right rail. Into a tree from beside it (a pencil in a section's heading)
  the arrows land on the row nearest that way, which becomes its stop.
  A control set in a tree's row (the pencil in the right rail's Notebook
  heading) is the row's own, as a card's speech bubble is: → on the row, open,
  gives it the focus before the rows under it; from it → goes on to the first
  of them and ← comes back to the row. A row with no such control keeps the
  tree's → (open a folded row, else go to its first row).
  On a Notebook page's cards, ↑ above the first card and ↓ below the last go
  on to the page's controls (docs/decks.md): below the last, the rail's foot
  at the page's end.
  On a message's bar ← and → move along its buttons, and ↑ and ↓ go on to the
  message above or below, as from the message. On a dossier's title bar glyphs
  ← and → move along the title bar between Reply, Pop out when offered, ⋯ and
  Close, and past its end on to the pane beside. ↑ and ↓ stay the messages'
  (docs/reply-stacks.md, "The title bar and the message bar").
- **In a pane, off its keys.** On the logo block, the outline's chips,
  the rail's foot, People and the right rail's Notebook controls, ↑ and ↓ move within that
  pane, and ← and → too; past the pane's edge ← and → go on to the pane beside,
  as from the messages.
- **Every other page.** The Outcomes home, an outcome's own page, its pipeline,
  an item, Health and the measurements have no panes: the arrows move between
  their controls. With nothing focused, ↓ goes to the first control in view
  from the top, ↑ to the last, → to the first from the left and ← to the first
  from the right. So it is on a topic or a Conversation with no messages yet,
  where there is no message for ↓ to light. With messages, ↑ and ↓ light one,
  and ← and → go to the pane that way where it shows, else, as here, to the
  first control from the right or the left: on a phone both, and on an iPad
  with a keyboard → (the right rail is behind "Pipeline & pages" below 1181px).
- **On a phone**, in the side rail's drawer, the arrows move as they do beside
  the topic: the outline's rows (New outcome the first), the chips, the
  logo block and the rail's foot, never the page behind the drawer. The drawer opens with the focus on the
  open topic where it shows and is live, never on a copy of it in a list not
  drawn or kept inert while the outline draws its own, so the arrows always
  start there.
- **In a pop-up** (the Reader, Topic settings, the guide, a sheet) the arrows
  move only through it, never to the page behind; a menu, a radio group and a
  picker keep their own arrows.
- **Reading is kept.** A focused box that can still scroll that way (a long
  message in the Reader) scrolls first, a third of what it shows at a time, the
  same in every browser; once at its end the arrows go on (at 390 ↓ through a
  long message reaches the reply below it). From the message's words, → goes
  to the first link in them in sight, and ← from a link with nothing more to
  its left comes back to the words. While the next control that way is out
  of sight, the arrow scrolls toward it, a third of a window at a time, so the
  words between are read on the way; once it shows, the next press lands on
  it. What a box that takes the focus itself has scrolled out of sight lies
  no way of a focus outside that box, as the eye sees: a link scrolled up out
  of the Reader's message is not above its header, and ↑ from the header
  leaves the message where it was read to. The arrows reach such a control
  from the box: the box scrolls, and → goes to the link once it shows. A box
  that takes no focus is no such way in, so what it has scrolled out of sight
  lies where it is drawn. In a tall Check recovery dialog, ↓ from Close
  scrolls toward the acknowledgement and Prepare this reply again. Then ↑
  reaches them. From a control
  in a box that scrolls, the box scrolls toward the next one out of sight in
  it, and the focus scrolled out of the box meanwhile is where it went out, on
  the box's edge, never over what lies past it.
- **A control pressed, not typed in.** A checkbox ("Mark it reached anyway"
  in the reach box, the acknowledgement in Check recovery) holds no arrow,
  as a button holds none: each goes on to the control that way. A select (the
  agent a card's ask goes to) keeps ↑ and ↓, which choose among its options;
  ← and → go on along its line. A radio group and a slider keep their own.
- **Never in writing.** In a field the arrows are the writing's, as everywhere
  above, but for ↑ and ↓ in a one-line field (a title, a name, a pipeline's
  "Add an item…"), which has no line above or below its own, and every arrow
  in a field with nothing written in it (an empty reply, an outcome's "Write
  the target"): they go on to the control that way, so a field the arrows land
  in never holds them, and the + beside an empty reply is a ← away. In words ←
  and → stay the writing's, and so do ↑ and ↓ in a box with words in it; a
  field that offers suggestions (a name to pick from a list) keeps its arrows
  for those.

## Everywhere

- **Escape** in an eligible writing field keeps what was typed through its
  Return owner; the next Escape closes its container. Messages keep their
  CmdReturn/draft rule. See [Dismiss without losing work](experience-guidelines.md#dismiss-without-losing-work).
  Outside writing, Escape or ✕ closes the pop-up and keeps writing; a press
  outside closes it too (`web/dismiss.mjs`, docs/links.md).
- **?** opens this guide.

## The checks that hold these rules

Every act on this page has a row in `tests/acts.json`: the item it shipped
with, a break that stops the act where the code does it, and the check that
must then fail. `tools/acts.py tests/acts.json --evidence DIR` applies each
break, runs its check, and requires the check to fail on it and to pass once
the break is undone (docs/tools.md). A check is named for an act only when its
row is caught; a test file that sits near the act is not a check of it.

The topic page's and the writing's acts are pressed by
`tests/topic_reading_native.mjs`, in Chrome for Testing (`native-reading`) and
Safari's engine (`native-webkit-reading`), at 1280 wide with a pointer and keys
and at 390 wide with touch; each reads what Core then holds, not only what the
page painted. Its checks, by rule:

- The light, ↑ ↓, Return and a phone's two taps: "reading ↑ and ↓ move the
  light, …"; Reply on the bar: "reading Reply on the bar opens the Reader …";
  what the keys select coming into view: "reading ↓ and ↑ down a long feed
  bring each message fully into view …" (with the click, the tap and the
  pointer resting near the bottom scrolling nothing) and "reading a dossier
  taller than the window, its header selected by ↓ or by ↑, …" and "reading
  a dossier showing its whole first message, its chevron selected by ↓, …", at
  both widths in both engines; the #img list: "reading #img: ↓ and ↑ through a
  long list of images …"; the rails, the header's buttons and the way back
  into the messages: "rail what the keys select comes into view …"
  (`native-rail`, `native-webkit-rail`); a deck's cards, under every key that
  leaves a card picked, and a click scrolling nothing: "notebook on the cards
  page, every key that leaves a card picked …" (`native-notebook`,
  `native-webkit-notebook`); the rule's geometry, the scrolling area and its
  `scroll-padding`: `tests/ui_reveal.test.mjs`;
  a click, a tap or the pointer moving giving the keys' place, and not from
  writing or a composer's panel, nor by a press on the bar while writing,
  under keys moving a still pointer, or by touch: "reading stacks a
  click or a tap in a message moves the keys' place there …" and "reading
  stacks the pointer moving onto a message or a dossier gives it the keys'
  place …"; dossier Return follows the superseding item784 N1–N7 checks
  in `tests/visible_return_784_native.mjs`; click/pen/title-field Rename remains
  in `tests/stack_native.mjs`;
  Tab through the bar and the ⋯ menu: `tests/links_native.mjs` ("header Tab
  reaches a message's ⋯ …", "header a message's ⋯ copies its link …").
- A cut-off message: "reading a cut-off message scrolls in place …", and a
  press held on it as its whole message arrives: "reading a press held on a
  cut-off card while its whole message arrives still opens it …". Safari's
  engine in the harness has no finger drag, so there the box is held to scroll
  and to stay under 60% of the window; the drag runs in Chrome.
- 👍: "reading the bar's 👍 and the card's 👍 count …", "reading 👍 in the
  Reader beside Send …" and "reading a thumbs-up an agent gives shows on the
  card …"; the Reader closing on a 👍 given on its quiet line (opened by a
  click, the cursor never in the reply) or with the cursor in the reply, and
  staying open when the 👍 is taken back or Core refuses it: "reading 👍 given
  in the Reader closes it as Send does …"; a 👍 reading its message, with the counts and the New line,
  on a second page and after a reload: "reading a 👍 on an unread message reads
  that message at once …"; a 👍 on a card marked unread, clearing its mark:
  "reading a 👍 on a message marked unread clears the mark …", and in Core
  `tests/test_reactions.py`; an agent's
  `thumb`: `tests/test_agent_verbs_reactions.py`. ✅ and
  🚫: "reading ✅ and 🚫 on a go-ahead ask …"; an agent's `--go-ahead` and what
  `read` says of both: `tests/test_agent_verbs_reactions.py`.
- How cards read (docs/topic-reading.md): "reading read cards sit back on the
  read fill …", "reading the reply arrow says "You replied at" …" and
  "reading replies gather into a stack …"; every act on a reply stack (the
  head's row, rename, Star and the rail's Starred, Fold and Unfold, ⌘↑ ⌘↓ reorder and ⌘→ archive (1037), ⇧⌘↑ ⇧⌘↓ and Split
  back out, → ← and ⌘Z, the New line, the Reader's ↑ ↓, the phone's sheet
  and swipe, the trackpad's two-finger swipe): the "reading stacks …" cases in `tests/stack_native.mjs`
  (docs/reply-stacks.md).
- A card's lit passage: "reading a passage the pointer rests on lights on a
  topic's card and a dossier's …", on a topic's card and a dossier's, with
  words before and after the passage: ⌘C copies exactly the lit words, read
  back through the browser's own clipboard, Return quotes the same words, ⌘C
  in the Reader copies its own lit passage, Shift grows the light, and the
  keys light no passage. "reading a card's lit passage goes out as the focus
  moves to a control of the message or to writing …": Tab through the lit
  message's ☆, 👍, Reply and ⋯, and ⌘Return into writing, each with no
  passage lit; Shift-Tab back to the card, where the pointer lights a passage
  again and Return quotes it. "reading Shift-click on a card grows the light
  and opens nothing …": a Shift-click grows the light, opens nothing and
  leaves no selection of the browser's; words selected in another passage are
  what Shift grows the light from, giving way to it; and Return on words
  selected quotes exactly them, not the passage lit. "reading a cut-off
  card's lit passage goes out as its whole message arrives …" lights the
  excerpt's last sentence, cut mid-word, while the whole message's read is
  held in the server, then lets it arrive; "reading an edit arriving under a
  card's lit passage …" lights a sentence of the person's message and saves an
  edit of it from another device. In each, once the card is drawn again no
  words are lit, ⌘C copies the whole message as written, Return quotes
  nothing, and the pointer on the new words lights a passage of them, which
  ⌘C copies and Return quotes exactly. "reading Shift-click on a link in a
  card's words opens it in a new window …": a Shift-click on the card's
  words grows the light and opens nothing; one on a link in them is left to
  the browser, one new window opens at the link's address, and the link grows
  no light, from words selected in the passage before it or from the passage
  lit. "reading a card's passage light at 390px with a pointer …" (and 375,
  320): none off the words, lit, kept off the words, grown with Shift, out at
  a control of the message, and quoted by Return. "reading a reply's card drawn
  again with its own words …": a reply's card drawn again with the same words,
  as the message it answers is edited elsewhere, keeps its light, which Return
  quotes. "reading a card's lit passage goes out as the message's ⋯ menu takes
  the focus …", from the bar's ⋯ or a right-click; "reading Tab off a lit
  passage on a dossier's card puts the light out …" empties
  `CSS.highlights`' `lit-passage`. "reading Return on a card still showing an
  older revision …" quotes the card's words and names the card's revision
  (docs/message-edit.md "Quotes"). The field behind a card's lit passage is
  the Reader's height (docs/reading-colors.md). That the passages are the
  Reader's, over exactly their characters on a card's blocks:
  `tests/ui_message_format.test.mjs`.
- ⌘C: "reading ⌘C with nothing selected copies the lit message's words …",
  with a selection, the composer and no lit message left to the browser; a
  cut-off message's whole words are read as the person's act, so they copy
  while the server's background lane is busy.
- Show full message on a busy lane: "reading Show full message shows the whole
  message while the lit card's read ahead is slow …" holds that read ahead in
  the server and needs the whole message shown.
- ?: "reading ? and the rail's "? Pointer, keys and taps" open the guide …".
- Images: a displayed thumbnail opens its image in a new tab by click, tap
  or Return (item 651, `tests/thumbnail_open_native.mjs`, `native-compose`);
  the containing picker row's words still choose it. "reading #img in the topic's composer and in the Reader …" picks
  with ↓ and Return and with a tap, narrows by name, shows each thumbnail and
  takes the #img words out as one edit ⌘Z puts back; "reading Paste image: …"
  opens + and reads the button there, presses it, presses Choose file beside it
  and pastes with ⌘V in Chrome, and in Safari's engine, which tells a page nothing of the
  clipboard, reads Add image. A paste into the Reader and a row's thumbnail:
  `tests/reader_images_native.mjs`.
- ⌥↑ and ⌥↓: "reading ⌥↑ and ⌥↓ move the line …", in the composer and the
  Reader, and "notebook while a card is written, option-Up and option-Down …"
  on the cards page; which line moves: `tests/ui_line_move.test.mjs`.
- The save dot's timestamp, shown on pointer hover and kept in the DOM on touch:
  "reading the saved dot keeps the save time and reveals it on pointer hover …".
- @names add recipients as the person types, and an explicit audience choice
  holds when Core prepares the send. Prose, inline code, code fences and quoted
  lines share fixtures in `tests/ui_at_names.test.mjs` and
  `tests/test_at_names.py`. Browser tests cover a trailing @name to a visitor,
  clearing the audience, removing one recipient and the topic’s follow action
  in `tests/visiting_agents_739_native.mjs`.
- Escape and a press outside a pop-up: `tests/ui_links.test.mjs` and
  `tests/links_native.mjs`.

The keys across the panes are pressed by `tests/outcome_rail_native.mjs`
(`native-rail`, `native-webkit-rail`): "rail the arrows move through the
outline as a tree …", "rail ⇧⌘← and ⇧⌘→ fold and open every outcome …",
"rail ⌘↑ ⌘↓ move an outcome, and a topic within its outcome, …" and "rail
→ and ← move between the outline, the messages and the right rail, …"; where
a move leaves the focus: "rail a press on an outline row opens its place in
place with the keys kept on the row without a ring: …", "rail a press on
the row of the page being read moves nothing and keeps the keys on the row,
…", "rail a press on a row whose move the page refuses keeps the keys on the
row pressed, …", "rail a press in the outline on what opens there keeps its
own way: …", "rail a mouse press in the right rail rings nothing, nor once its
section draws again: …", "rail at 390 the drawer opens on the place being read,
with no ring, after a move the outline did not begin: …", "rail the Reader gives
its opener back ringed only as this opening found it: …", "rail outcome clicks
toggle topics and waiting opens the exact unloaded question" and "rail a press on a right-rail row that moves in place
puts the focus on the page reached, …"; the steps the arrows take: "rail → on an
open outcome goes into the messages, …" and "rail in the right rail → and ←
open and fold a section without ⌘: …"; the header's buttons: "rail ↑ from
the top message reaches the buttons at the top of the feed, …", and the
former filters' row under them: "reading coordination the keys go on from Show agent
coordination: …" and "reading coordination ← and → move along the filters'
row, Read it among them, …" (`native-reading`, `native-webkit-reading`, at
both widths; the coordination placement expectations predate467 and are not
a compatibility gate for its new row) and "conversation the keys go on from Only new: …"
(`native-conversation`); ⌘Return:
"rail ⌘Return starts a new message in the place the keys are on: …". What
each key means, and that none acts in writing: `tests/ui_outline_order.test.mjs`.

The arrows everywhere are pressed by `tests/outcome_rail_native.mjs`
(`native-rail`, `native-webkit-rail`), each case marking every control on show
and pressing every arrow from each, natively, to show the arrows reach them
all and none loses the focus to the page: past the outline's edges, "rail
arrows ↑ above the outline's first row goes on up the side rail …" (↓ below
the last row reaches the Settings monogram); the right
rail, "rail arrows ↑ above the right rail's first section reaches …" (its
old name-row and scope-chip expectation is retired by 788; native repointing
is tracked separately, and that case is not current proof of the new rail);
below the messages, "rail arrows ↓ past the last message goes on down the page
…" (at 1280, 390, 375 and 320); the bar, "rail arrows on a message's bar ← and
→ move along its buttons, …"; a dossier's title bar, "reading stacks ← and →
on a dossier's title bar glyphs …" (`tests/stack_native.mjs`, `native-reading`,
`native-webkit-reading`); the pages with no panes and a one-line field,
"rail arrows on the Outcomes home, an outcome's page, its pipeline and its
Conversation, …" (at
1280, 390, 375 and 320); a Notebook page's cards, "rail arrows on a Notebook
page's cards ↑ above the first card …"; a control out of sight, "rail arrows
a control out of sight is scrolled toward …"; the phone's drawer, "rail
arrows on a phone, in the side rail's drawer, …"; the pop-ups, "rail arrows in Topic settings and the
Reader move between their controls …"; writing, "rail arrows in writing
are the writing's: …"; a checkbox, "rail arrows from the reach box's
checkbox …" (and the review's acknowledgement in "navigation correction
retry chain …", `native-navigation`); a select, "rail arrows in a card's ask
form …"; and a topic and a Conversation at every width, the header's top row
and nothing focused among them, "rail arrows on a topic and a Conversation …"
(at 320, 375, 390, 820, 1024 and 1280). Each case that marks every control
also fails on a press that leaves the focus where it was while a control lies
straight that way (in sight, or out of sight only by the page or a box the
focus is in), unless the press acted there (opened or folded something,
switched a stack, or said so in a live region). Where an arrow lands by the geometry, and which arrows a
form control keeps: `tests/ui_arrow_reach.test.mjs`.
