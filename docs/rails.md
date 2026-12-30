# The two rails of a topic and a Conversation

A topic page and an outcome's Conversation have a rail on each side. On the
left is an outline of every outcome. On the right are the outcome's things.
Moving between topics, Conversations, outcomes and Outcomes home does not load
the page again: the outline stays the same element, and the page's main content
changes. Outcomes keep their visible side rail. Outcomes home keeps its current
full-main list and hidden rail, retaining that outline for the next move.
Pipeline and Health still load as before. The Outcomes home lists the outcomes with no
heading of its own above them; a press on one, or Return on its row, opens its
Conversation, and one with no Conversation yet opens its page (`outcome_rail_native.mjs`,
"rail on the Outcomes home a press on an outcome opens its Conversation …").

The code: `web/in-place-navigation.mjs` (the shell that keeps the rails across
moves), `web/outline-rail.mjs` (left), `web/things-rail.mjs` (right),
`web/rails.mjs` (wires the two into the shell) and `web/rails.css`. The page
itself, `web/app.mjs`, changed in only a few ways. It begins a run of the
shell as it starts, and tells the shell when it is up or that it could not
start. Its guard hands a confirmed move to the shell, and loads the page as
before when the shell declines. It renames its own address through the shell.

On a topic or Conversation, plain Return follows the visible strong outline:
a message or dossier gets the same reply as its Reply arrow; selected or lit
words retain the existing quoted Reply. With nothing outlined, Return focuses
the reply box in a single Chat dossier. Elsewhere it opens New message
on the current page without navigating. Hovering a rail row is not
selection. A button or link showing its focus ring keeps native activation,
and writing keeps Return. Hidden, clipped or unringed focus cannot take it.
The row-activation rules below apply when the row shows its focus ring.
(`web/pane-keys.mjs`, `web/message-menu.mjs`, item 784)

In a Conversation, **More for this outcome** (⋯) occupies the topic menu's
place beside the title. It offers the outcome row's actions in the same order,
excluding Move up, Move down and their shortcuts. Rename… edits the outcome
title in place. Enter saves against the revision that opened the editor and
Escape cancels. On a phone, New topic and New folder open the outline first.
(`tests/conversation_outcome_menu_1537_native.mjs`, item 1537)

On a phone, a topic or Conversation starts with one row of round controls.
Outcomes and topics opens the outline and carries the unread total and waiting
light. The pencil opens the existing writing sheet. Note opens that sheet on
Note and appears where the topic Notebook is writable. Conversation omits Note.
The right rail keeps its Build unread badge. For you sits between the outline
and the right-hand controls, shows only when there is something for the reader,
and abbreviates to its question mark and count below 300 px of row width.
The outcome name sits above the title.

## The outline

The rail offers Compact, Regular and Roomy. Regular is the default
and keeps rows on one line at larger type. A device with Roomy saved under
the earlier setting keeps Roomy until a choice is saved under
`theseus-rail-spacing`. A dragged width takes precedence in all three
spacings on desktop. On phones and touch screens, Compact and Regular use
the same type sizes as on desktop with 44 px rows for outcomes, folders,
topics and stars. Roomy keeps its second line for status and actions on phones.

By default, each outcome has a disclosure chevron, a name and a speech balloon
beside the name. Pressing the name opens the same page as the balloon and unfolds
the topics. On that page, pressing the name folds or unfolds the topics in place.
On a phone, navigation closes the rail and folding leaves it open. The chevron
always toggles the topics in place. The balloon opens the Conversation, or the
existing page for a legacy outcome. On a phone it has a 44 px target and
stays beside the shortened name.

A folded outcome shows its full Ask count beside the name. When the outcome
is open, the balloon counts only Asks that no visible topic row shows. That
includes Conversation, topics hidden by a filter or fold, and topics yet to
load. A topic shown in several folders counts once. If a folder fails to
refresh, its old badge cannot subtract more than the latest topic count.
The pill disappears at zero. The header still counts all Asks.

With **One outcome at a time** on in Prefs, a reader with multiple outcomes
can press initials to show just that tree. ⌘-click toggles one tree. A long touch opens
its menu. ⇧-click adds the range from the last press. At least one stays
open. ↑ and ↓ move focus between initials. Return shows just that tree,
and ⌘-Return or Space toggles it. Each open outcome has an ink ring.
A closed outcome with new activity has a pip at the strip edge. A gold
count on the initials shows how many items need you. Open initials and
the New outcome tile have neither mark. Hover for 1.5 seconds to see just
the full name. Keyboard focus shows it immediately. The accessible name
includes the new and needs-you counts.
Option-click initials to dim or restore that outcome. Shift-Option-click
keeps that outcome bright and dims the others. Both layouts use the same
Dim views. Drag initials up or down with a mouse to change outcome order
in both layouts. Escape cancels the drag.

Each selected list starts unfolded. **Show fewer** folds it to the usual
short list. **More topics** loads another page. The strip remembers these
fold choices separately from the ordinary outline.

In the phone drawer, **For you** sits below the totals and stays at the top
as they scroll away. Its count matches **waiting on you** across outcomes.
It previews the newest wait and opens the sheet across all outcomes, with
the current topic first. Close, Escape and Back return to the same rail
position. The header chip still opens the current topic alone.

With initials showing, **+** (New outcome) follows the last initial on
desktop and phone. The Outcomes heading still names the tree for screen
readers. The heading and its pencil stay out of sight. Press **+** or
use Return on it to focus the title field above the strip. Escape on an
empty title or another press on **+** closes it and returns focus to **+**.

The phone drawer scrolls as one list with either setting. Initials stay
beside the trees, above your Settings monogram. Only a strip too tall to fit scrolls on its
own.

On desktop, selected trees share one scroll in outcome order. The strip
scrolls separately. Each tree keeps its own place when shown alone until reload.
Your monogram stays at the bottom of the strip or phone drawer. With
the strip off it sits at the left of the foot. It opens Settings.
Opening a topic elsewhere adds its outcome to the selection.

The switch defaults to Off on this device (`theseus-one-outcome`). The
selection belongs to this tab, person and instance. Reloading or going back
or forward restores this tab’s selection. A new tab opened on a link starts
with that outcome alone. Opening Home in a new tab copies the device’s last
selection once. Later changes in another tab leave this one alone.
Turning the switch off restores the usual disclosures.

Outcome and folder rows reveal New folder and New topic on hover or keyboard
focus. On a phone both controls show on an open outcome. Right from an open
outcome name reaches the balloon, then the pencil, then New folder.
New folder opens the new folder's name for editing. A folder's pencil
opens a title line under the row and files the new topic inside that folder.
Right-click or press and hold an outcome name, its initials or its entry
on Outcomes home. Open in new tab comes first. With initials on, Show in
rail and Hide from rail change the same selection as ⌘-click. The last
visible outcome cannot be hidden. With initials off, Expand and Collapse
change the tree disclosure. New topic and New folder follow these choices.
The folder menu starts with New topic inside and New folder inside.

With focus on a left rail topic, folder or selection, press ⌘⌫ on Mac or
Ctrl+Backspace elsewhere. The shortcut archives selected topics and
deletes selected folder trees. On phones, use the menus. Editors, menus
and the feed keep their own keys.

**Delete folder** removes the folder, its subfolders and their shortcuts.
It archives the home topics you can archive. Conversation, previously
archived topics and other home topics you cannot archive move up to the
deleted folder’s parent or to the outermost level. **Ungroup** removes
only the selected folder and moves its home topics and subfolders up one
level.

One Undo restores deleted folders before separately archived topics.
After deletion, focus moves to the next available row. Undo returns focus
to the restored row unless you moved focus while it was working.

Left-rail destinations live in `data-href` so hovering or focusing a row does
not put a URL preview over the rail. The tree keeps one Tab stop and arrow
navigation. Standalone rows have the link role and their own Tab stop.
Enter follows the row’s normal click path. Middle-click opens its current
address in a new tab, including the private topic once two people have a
thread. Message text and the cards on the outcome page keep ordinary links.

Choose **Open in new tab** from a topic, outcome, Conversation balloon or
starred dossier in the left rail, or from the topic header. The new tab
follows the link and the original tab stays in place. A topic opened in
a fresh tab expands its outcome alone. The desktop rail scrolls to that
outcome without moving the feed or taking keyboard focus. Scrolling or
using the rail during loading takes precedence. The action is absent
when several rows are selected.

The left rail shows activity on topics, folded folders and outcomes.

- **Read** has a muted title and no mark when nothing waits on you.
- **New** has a bright, semibold title and a short pip at the rail’s left edge.
  With monograms on, the pip sits on the tree guide for topics and folders.
  The open outcome’s title row has no pip in that layout.
- **Direct replies** have a gray count. Press it to open the oldest unread
  reply to you. Other unread messages, including named Tells, use the pip.
- **Waiting Asks** have an outlined gold pill marked “Ask” or “2 Asks”.
  Hover or hold to see “1 Ask waiting on you” or the plural count. The
  small monogram tile uses an outlined number with the same tooltip wording.
  The Ask takes precedence over a gray count. Screen readers announce both.

Press a topic title, its pip or its Ask pill to reach a question waiting
on you. With no wait, the row opens the oldest unread message, then the
newest message if everything has been read. Return follows the same rule.
Reading an Ask leaves the pill in place. Answering, snoozing or withdrawing the last Ask clears
the pill. A remaining direct reply then shows its gray count. The rail
uses the existing page counts and applies live attention updates to the
current row, including inside folders. The two header chips still count
new messages and waits separately. The right rail’s Build rows keep their
unread counts and destinations.

Folders appear first inside each open outcome. A folded folder sums activity
across its subtree, with each topic counted once. Opening it shows subfolders,
then its own topics. Alias rows keep the topic's marks and destination and
show where it lives. Done and Archived at the bottom of a folder count and
list its home topics. The outcome's own Done and Archived lines are for
unfiled topics. A person's
folder disclosures are kept in their current tab. A double-click on a folder name
selects the name in the inline rename box. The two clicks toggle immediately,
leaving the folder in the state where it began. The first click identifies
the name, even if folding puts a badge under the second click. Return saves
a non-empty name. Escape or an empty name keeps the previous name.

The left rail requests the root tree and unfiled topics in the same
`workspace_topics` read. It uses the flat list if Core says the tree was
truncated. Opening a folder reads its `folder_id` directly. Unavailable
placement metadata cannot place a row at the root. Folder changes refresh
the outcome's list, and the folder totals are read after the primary outline
paint. Navigation and reconnect refresh retained open folders. Reading or
archiving updates root and open-folder topic badges in the affected outcome.
Open lists start with the current topic's folder and can refresh while sibling
lists and closed-folder totals are still loading. The outcome home's card grid
also reads unfiled topics, with the same flat fallback when Core truncates
the tree. See [the list and count contracts](topic-list.md#workspace_topics).

Seven topic rows stay visible by default, chosen in list order so nothing
needing the reader folds. Every topic that waits on the reader, has unread
messages, or is the open page is always visible, with any
remaining slots up to seven filled by quiet topics from the top of the list (if
more than seven need the reader, all of them show and only quiet ones fold).
When topics fold, a `"＋ N more topics"` button (`"＋ 1 more topic"` when one is
folded, `aria-expanded="false"`) sits after the visible rows in the rail's key
tree. Pressing it opens every topic in place in list order and turns the button
at the list's end into `"− Show fewer"` (`aria-expanded="true"`), keeping focus
on the button and remembering the open choice per outcome in this tab
until `"− Show fewer"` is pressed. Outcomes with seven or fewer topics show no
button. Starred dossier rows fold and unfold with their topic, the Done and
Archived foot stays unchanged, and changes to which topics need the reader wait
until neither the pointer nor focus is inside that outcome's list so no row
vanishes under the hand.

- **Pencils.** A pencil means "new", the same glyph as New message and a new
  Notebook page (item 305). A quiet pencil beside an outcome's name starts a
  new topic there: a press opens the New topic title line under the row,
  folded or open, and Return starts the topic and opens it (docs/openings.md,
  "Client behavior"). The press opens and folds nothing, and the page stays.
  Without initials, the pencil beside Outcomes opens the New outcome
  title line under the heading. On a laptop a pencil shows while the pointer
  is on its row (or the heading) or the keys are on that row or on the pencil,
  and while its title line is open. On a phone, creation controls show at the
  heading and on open outcomes. A pencil stays visible while its title line
  is open. In Compact and Regular, a phone shows the two 40 × 36 px controls
  beside the name. In Roomy each has a 44 px target below the name.
  The pencils have names ("New topic in …", "New outcome") and tooltips.
  There is no + New topic row: the page's
  own New topic, pulled into the outline under the outcome being read, stays
  out of sight there, and stays on the outcome page and the pages with the
  side rail. Each title line has four states, at a phone's width as on a
  laptop: open and empty; refused, when Return finds no title ("Type the
  topic's title, then press Return."); busy, "Starting…" while its command is
  on its way, when a second Return sends nothing more; and refused by the
  server, in the server's words with the title kept as typed for Return
  again. In every one the line sits under its row or heading, clear of it
  and of its pencil, inside the rail or the open drawer. An outside press,
  focus leaving the line, or another press on its pencil saves a typed name
  in place and closes the box. An empty line closes without creating anything.
  The active title field keeps focus when the Agents view finishes opening.
  The outcome pencil counts as a topic row while its title field is open.
  In a full list it borrows the last quiet slot, leaving the current topic
  and every topic needing the reader visible. Canceling returns the slot.
  The busy label sits beside the title. On publication the confirmed link
  takes that space and the topic opens while list and order reads finish.
  An outside save keeps its title in place until the link can be shown.
  The outside control still does its usual job. Return and Escape with a title
  create and open the new topic or outcome. Empty Escape returns focus to its
  pencil. In an outcome or folder, Shift-Command-Return (Shift-Ctrl-Return
  off Mac) creates a topic without leaving the current page. The new row
  appears and the empty field keeps focus for the next title. In a topic
  rename field the same shortcut saves and closes, just like Return.
  In both fields ↑ and ↓ first move the caret to the start or end, including
  when text is selected. At that edge, the arrow moves focus to the row above
  or below and settles the name like an outside click. Shift-↑ and Shift-↓
  keep selecting text. The folder name box also saves on outside press or
  focus change, including the box offered after creating a folder. Leaving
  an empty folder name keeps its current name. If another folder change cannot be confirmed,
  the clicked link still opens. The tab keeps the queued name and its
  original write. When the earlier change is resolved, the name can be sent.

A folder addition, move or rename waits through a tab's sign-in check.
The tab can send the original change only after confirming the same reader,
instance, authority and destination. A busy service can retry the same
unrecorded operation three times. A move keeps its clock while it waits.
Other folder edits show a dot beside the field.

A refusal leaves the folder in its confirmed position and keeps the typed
name. The row names the action and folder, explains why it failed and offers
**Try again** for a new attempt. A lost answer instead offers **Check folder
change** for the original operation. Escape can close the editor without
removing that check. Signing out stops dispatch. The same reader can retry
after signing in again. The drawer reveals the recovered name and its
retry together. Moving the same rows elsewhere retires the earlier offer.
A move retry first checks that the destination still exists, even when
the move had no neighbour. If the folder was removed, the row names it
and asks for a drop somewhere else. If the folder still exists, the
original neighbour must still belong there, even when the saved order
is unchanged. A missing neighbour requires a fresh drop too.

The outline uses the highlight color for the current open topic or outcome
and the matching ink for its text, icons and counts. When the topic's home
is inside a closed folder, the outermost closed folder on that path carries
the bar. Opening the last closed folder returns the bar to the topic.
Closing a folder keeps the topic open. The first root read includes the
selected topic's home so this works before any folder contents load.

An outcome's Build topics show once, in the right rail (item 297). On an
outcome whose pipeline is on, an agent-created topic some piece is built in
(a release's among them) is a Build topic, and the outline lists it not: it is a row of the
right rail's Pipeline section instead, from when the piece starts until the
topic is Done, when it folds into the outline's Done (N) as any topic does. An
archived one is under Archived (N). Reopened, it is the right rail's again.
Human-created topics stay in the ordinary sidebar even when a piece names
them; they leave its open list only through Archive or Done (item 837).
Core says which topics they are (`workspace_topics`, `build`;
docs/topic-list.md), so the outline asks for its topics without them and the
right rail for them alone. While the pipeline is off, or on an outcome with
none, no topic is a Build topic and the outline lists every topic as before.
The topic being read is a Build topic when Core says so, and is then marked in
the right rail, not the outline. Turning the pipeline on or off, or a topic's
first piece, moves that topic's version (docs/topic-list.md), so the page
reading it reads it again and it moves between the outline and the right rail
at once, never in neither and never in both. Done decides: a topic marked Done
while its piece is still under way is in the outline's Done (N), and not in the
right rail's Now. Pages that keep the side rail they had (the
outcome's own page, its pipeline) list every topic, since they have no right
rail.

- **Unfollow.** In the outcome’s page or rail menu, choose Unfollow… and
  pick an agent to take your questions, including any already waiting.
  The picker starts with the last agent you chose if they’re on this team,
  then tries the coordinator. The rail shows Unfollowed and the agent’s name
  in place of activity badges. Change who gets questions… lets you switch
  agents. If your chosen agent asks you a question, the coordinator takes
  it if eligible. Questions nobody can take still reach you, even on a
  team without agents. The outcome leaves New. Open it to see its topics’
  unread messages and waits.
  Follow restores the global counts. These choices sync across your devices
  and leave Dim alone.
- **Counts.** A folded, followed outcome includes the unread total and
  the part sent by name in its accessible name. Pressing its unread pip
  opens the first unread topic. An expanded outcome leaves those details
  to its topics. Folding restores the latest total from `workspaces`
  without marking anything read. Counts change as the live feed announces
  each commit. On a phone and at middle widths "Pipeline & pages" still carries the
  Build-topic count to the right rail (`workspaces.build`,
  docs/workspaces-query.md).
- **Chips.** “N new” totals followed outcomes. “N waiting on you” also
  includes questions nobody can take in unfollowed outcomes.
  New shows only followed outcomes with new messages. Waiting dims rows
  without a wait. A followed outcome with only Build-topic unread remains
  included, with its Build counts in the right rail. Pressing it again shows
  everything.
- **Waiting favicon.** The main page uses the outline's waiting count, including
  its answer feedback, to tint the paper boat in the reader's highlight (881).
  Highlights close to the idle green use gold so the change stays visible.
  Hiding a dossier in For you leaves its wait counted. When the last wait
  settles, the tab icon returns to green. A [host alert](health.md#host-attention)
  overrides both states with a white boat on red. Clearing it restores the
  current waiting highlight or green. The PNG, home-screen icon, passkey
  pages and tab title keep their existing behavior.
- **Open and folded.** A new tab on an outcome or topic opens that outcome
  alone. Tab and Window in a floating dossier start the same way.
  On upgrade, the first tab for each reader and instance inherits their old
  shared folds once, even if it opens on Home. Other tabs that were open
  before the upgrade inherit those folds on their first reload or history
  return. When a topic press meets a new release, the departing tab saves
  its outline. A matching reader and session identify that tab even though
  the browser reports a new navigation. The saved rows still need their
  normal freshness checks. Fresh tabs open their destination and keep their choices
  on reload. A tab's existing choices take priority over the import.
  Desktop moves and reloads preserve manual choices, even a folded
  current outcome. A phone opens the current outcome on arrival. Outcome
  and folder choices are scoped to this tab, reader and instance. The tab
  also keeps the rail scroll position, topic disclosures, right rail sections,
  shelf folds and last Settings section. Switching tabs still brings in
  live updates. Appearance, widths, hotkeys, archive layout and Wheelhouse
  detail stay on the device.
  The existing keys open
  or fold one outcome or all outcomes (⌘→ ⌘←, → ←, ⇧⌘→ ⇧⌘←;
  docs/interaction.md, "Keys across the panes"). Open-all and Fold-all keep a
  default for outcomes loaded later too; later individual choices are kept
  as exceptions. Another all command clears those exceptions.
  New/Waiting filters temporarily open all outcomes they show and leave the
  kept choices intact. Each disclosure is an ordinary Tab-reachable button
  with `aria-expanded` and `aria-controls`; the name row also retains the
  tree's expanded state. If tab storage is unavailable, choices hold for
  the current page. If a fresh tab cannot record that it skipped the
  upgrade and storage recovers before reload, it may then inherit the
  old folds. Cross-device dossier state is separate work (858).
- **Order.** Outcomes keep the order the `workspaces` view gives them, and
  topics their stable default position, newest topics first, until the reader places them with ⌘↑
  and ⌘↓: then their own order, which Core keeps for them on every device
  (docs/outline-order.md). A new message changes counts and lights, never the
  order. A topic new to the reader appears at the top once and stays there
  until the reader moves it. There is no "Not in an outcome" group.
- **Keys.** The outline's rows keep one roving Tab stop, with a separate Tab
  stop for each disclosure: ↑ and ↓ move through
  its rows, with the balloon just after the name. Return on an outcome name
  opens its page and topics, or toggles its topics on that page.
  Return on a balloon opens the outcome's Conversation or
  its older page. Right on a folded outcome opens its topics, and Right from
  the open outcome name reaches the balloon. Return on its pencil opens
  the New topic line. Up from the first outcome lands on **+** with
  initials or the heading pencil without them. Return opens New outcome.
  ⌘Return starts a new message in the row's topic or the outcome's
  Conversation. A click or a tap on a row leaves the keys on it, wearing their
  ring (item 462). Settings → Keyboard shortcuts lists them in plain words.
  The row the keys reach comes into view by the one rule for what the keys
  select (docs/interaction.md, "What the keys select comes into view"), in the
  rail's own scrolling, never the page's under it.
- **The outcome being read** always has its row. Before the outline's list has
  reached it, a provisional row with the page's title for it stands in its
  place. Its topic list is the page's own (`TopicRail`). Once that list has
  loaded and the outline has drawn the outcomes above it, the list moves into
  the outline under its outcome, so nothing above it pushes it down as it is
  pressed, and its guard, its paging and its live updates are the page's own.

The outline lists no Notebook (item 464): under the outcome being read come
its pencil and its topics, and then the next outcome, for the pointer and the
keys alike. The outcome's Notebook pages and their pencil are on the outcome's
own page.

On a phone the outline is a drawer behind "☰ Outcomes". At 760 px or less it
fills the screen. Close stays in the upper right as the list scrolls.
Pressing it or Escape returns focus to the opener. Wider touch screens keep
a narrow drawer with a backdrop that closes it when tapped. The drawer is
opaque in both looks. Following a link closes the drawer at either width.

The "☰ Outcomes" button shows a count in the chosen Highlight colour
when something waits on you, or a grey
dot when there is only New. The accessible name and drawer give both counts
when present. The drawer opens on the row the keys or a tap chose last
there. After a move begun elsewhere (back, forward, a link in the page, the
right rail), or before any choice, it opens on the place being read. Only
opening the drawer with the keyboard draws a ring.
In the header's row the outcome's name gives up
its room first, down to none, and its place then costs nothing beyond the one
gap between the pills, so "☰ Outcomes" and "Pipeline & pages" share the first
line whenever the two pills and one gap fit the row: at 375 and 390 in every
state, and at 320 with nothing new, with the light alone, with a count, or
with a count of two digits and nothing waiting. The name sits between them,
its words a gap from each pill. It is clipped only when its words are longer
than the room left there (about 37 to 102px at 375 and 390, less at 320); a
short name shows whole. Where the two pills and one gap do not fit, at 320
with the light and a count of one digit or two, "Pipeline & pages" goes
under, on the row's second line, whole and inside the screen. Nothing scrolls
sideways: at every width and in every state, no part of the page ends past
the screen's right edge. A line under the header says what is new in other
outcomes and what waits there, and tapping it opens the drawer.

The page's notices sit under the logo block at the top of the outline, as one
group (`index.html` `#page-notices`): the status line (a start that failed, an
act on a card not settled), the wakes', the updates' and why a move stayed.
At a laptop's width the rail keeps its scroll from page to page, so the group
is pinned at the top of the rail while any of them shows, on the page's own
paper; the notices stack one under the other there, and nothing scrolled under
them draws through. In the phone's drawer they stack at its top the same way
(`outcome_rail_native.mjs`, "rail the page's notices stack and never draw over
each other …", item 547). A reply whose send is not confirmed holds no move
(`docs/replies-in-doubt.md`; "rail a reply whose send is not confirmed holds no
move …").

The page retries a lost display or live read quietly. A notice appears only
if the read still fails after two retries and at least two seconds have
passed, or three seconds during reconnection. **Try again** repeats the
failed read. A failed retry leaves the control available. Closing the notice
lets automatic retries continue quietly. Success clears it. A new load of
the right rail cancels the previous load’s reads (`web/read-notices.mjs`,
`web/things-rail.mjs`).

When a command loses its reply, the page names the action in its own notice
and offers **Check again**. A notice belongs to the original operation, so
checking or dismissing one leaves the others alone. A matching recorded
success clears it. A rejection explains that the action could not be saved.
The browser translates the server's internal explanation before any page or
inline notice can display it.

Automatic reading reports, including the read sent when opening **New**,
check for a lost receipt quietly. They make at most two receipt lookups.
Only a matching operation for the same reader, authority, topic, range and
message revisions can confirm a sighting. **Mark all read** still offers
**Check again** until the action settles or the reader dismisses the notice.

Feed actions and folder selections keep their own retry and Undo rules.
Other actions first look up the receipt for the saved operation. A check
never creates a fresh command. An explicit unknown result can retry a
supported sidebar or card change with the same request and revision.
Checking a send only reads its receipt. Unconfirmed writing stays with its
existing editor and recovery controls (`web/command-checks.mjs`,
`tests/command_checks_1338_native.mjs`).

### The rail's foot

The foot has one 28 px user monogram with a 44 px target on phones and
coarse pointers. It stays at the bottom of the monogram column while the
outcomes scroll above it. Without a strip it sits at the left of the foot.
On pages without a rail, the foot ends the main column. The shell keeps
one copy as the reader moves between pages.

Press the monogram to open Settings on You. On a phone it opens the
section list with You first and Help last. Choose You for your name and this
Theseus instance. A signed-in person can also stop an operator from posting
on their behalf or sign out of this browser. The Settings shortcut (⌘, or
Ctrl+,) remembers the last section you chose.
Opening Settings from the monogram or ? leaves that choice in place. Press **?** outside writing to open Help.
The guide links to Settings → Keyboard shortcuts. The three lists come
from `pane-keys.mjs`, followed by the reader's current Option-number
assignments. `tests/rail_tiles_1559_native.mjs` checks these paths and
the signed-in account in both drawer and desktop layouts.

The Settings button and the Health entry inside it share the same alert
dot. [Health](health.md#where-it-is) opens inside Settings. Operators can
also open [People](passkeys.md) there. On a phone, **‹ Settings** returns
to the section list. The Health browser check covers the alert and the
position of the foot at 320, 375 and 390 pixels and on a laptop, in light
and dark looks (`health_native.mjs`, “health lit at the foot of the side rail …”).
Every page's run moves the foot to the end of the rail again, so a drawn page
never shows where the shell put the outline; what that placement holds is the
move in place itself, where the rail is put back in the order the shell first
gave it and the foot stays last throughout. That is checked by "rail the
outline keeps its scroll when it moves in place to a topic …", which watches
every state of the rail in the move.

### Starred dossiers under topics

The outline tucks the reader's starred dossier titles under each loaded topic,
with a star and the theme's distinct readable warning-text color. Equal names
keep their real dossier identities. The empty name uses the feed's first-message
preview. The title and unread badge both open a waiting Ask, the oldest
unread message or the newest message within that dossier, in that order.
The writing guard still applies. Down visits these children and Left returns to their topic. Folded
or unloaded parents have no orphan titles. See [starred-outline.md](starred-outline.md)
for scoped paging, updates, access failures and the native checks (item 715).

## The right rail

The right rail starts with **Notebook**, **Pull requests**, and **Files**, then
shows **Waiting for…**, **Previews**, and **Skills and tools** when present.
**Pipeline** is last (item 788, revised in 12252). The right rail always shows
this topic's things, the Conversation included. The outcome's Notebook pages
and their pencil are on its page. The page resolves an old `?conversation=`
address and renames it to that Conversation's `?topic=` address before the Shell
hands the rail its route. There is no separate outcome scope in this rail.
If a non-topic route reaches the rail's ready step, including an address changed
during startup, the rail closes, hides and removes its opener through the same
cleanup used when beginning an outcome page. It starts no reads or subscription.
There is no Topic/Outcome switch, keyboard scope choice,
name row or Starred section; starred dossiers remain in the outline. The generic
arrow owner reaches the controls actually present, without a scope destination.
A section with nothing in it does not show, except a writable empty Notebook,
which keeps its pencil and says No pages yet. When none shows, one quiet line
says the place refers to nothing yet.

Notebook pages are no longer rendered at the bottom of the dossier feed. The
right rail lists them, and existing page links still open the shared Notebook
sheet. Initial bounded Notebook reads and admission checks remain: their cache
supports source reads and revision tracking, but memory updates do not repaint
the feed. The same current-topic pencil, permission check, paging, changed light,
creation receipt and retry identity remain owned by the existing Notebook code.

Right-clicking a Notebook page in the minimized right rail opens that page's
existing Notebook menu (1203). The menu key, Shift-F10 and touch hold use the
same door. Actions confirm the page's current source and owning topic before
being offered; navigating away closes or cancels the menu. Selected text keeps
the browser's menu, and an ordinary click still opens the shared Notebook sheet.
The rail uses the shared Notebook action adapter, so new page actions appear in
the same menu on each surface.

- **Pipeline** lists the outcome's Build topics, each once, with stages from
  the `pipeline` view: under
  Now each topic a piece is being built in, one row for it however many
  pieces it holds, its row its topic's (Core names these topics on every page,
  `building`, so however many Build topics there are, each carries its marks);
  then Ready for review, the Build topics that are, until someone marks them
  Done; then Other Build topics (a piece set aside, finished or held, a topic
  reopened). Each group is in the reader's own order of the outcome's topics
  where they have placed them with ⌘↑ and ⌘↓, as the outline is
  (docs/outline-order.md), and Core's otherwise (under Now, the pieces nearest
  to live first: docs/pipeline.md, "Now's order"). Each row
  carries what the outline's row would: the unread count, marked when part of
  it was sent to the reader by name, where it stands (Waiting on you, Ready
  for review…), the work ring, and the mark of the topic being read; one that
  waits on the reader opens at the question, as in the outline. The Build
  topics show on a topic as on its Conversation, since they stand in for the
  outline's rows. Live and Next remain on the outcome's pipeline page. Its
  heading names the current topic's stage, if any, and how many messages in
  all the Build topics are new to the reader ("Build · 3 new", from
  `workspace_topics`' `builds`), so a folded section still
  shows it. It lists 20 Build topics, and More topics brings 20 more; Return
  on More topics hands the keys to the first topic it brought. The keys reach
  each row like any other in the rail, and Return on one opens its topic in
  place with the keys staying on its row. Below 1181px, "Pipeline & pages"
  carries the same count.
- **Waiting for…** is the Now and Next items the reader raised in this
  topic, at their stage.
- **Notebook pages** come from `memory_items`: this topic's own pages, each
  with its light. Its heading carries the pencil that starts a new page in
  this topic's Notebook for someone Core lets write it (docs/notebook-pages.md), so it
  shows with No pages yet when that Notebook has none. It lists 20 pages, its
  count saying "20+" while there are more, and More pages brings 20 more.
- **Pull requests** shows the PRs Core indexed in the topic's messages.
  Core records the share and its source. A PR's state is unknown here.
- **Links** combines artifacts, previews and Notebook pages shared in the
  reader's topic with the outcome's saved Links. The rail and open dossier
  covers use the same background `topic_links` snapshot. The
  selected-links menu copies the URLs one per line. Remove applies to
  everyone in the outcome and has one Undo in feed history. Core checks the
  selected addresses and revisions together before applying any removal.
  New preview removal overrides count toward the 500 saved Links limit.
  `workspace.link_batch_remove` takes a `workspace_id` and up to 100
  `{url, revision}` targets. Its receipt identifies the changed and already
  removed URLs. `workspace.link_batch_undo` takes that outcome and the
  actor's original `operation_id`. It restores the recorded rows if their
  revisions still match and drops the preview overrides created by the batch.
- **Files** uses `topic_images` with `include_files: true` for the current
  topic. A PDF tile names the file. Activating it reads the
  verified bytes through the message and starts a download. Clicking a
  displayed thumbnail opens its image in a new tab (item 651, docs/images.md).
  Return on the containing image link still opens that message in place.
  The selected-files menu can copy the image links and the source links for
  PDFs and downloads. Archive counts each eligible source dossier once, even
  when several selected files belong to it. Core checks the dossier's
  placement revision and clears New through the observed topic boundary
  for those dossiers. The archive batch has one Undo in feed history.
  If a named source read exceeds Core's response limit, the menu checks the
  same sources in smaller reads before it takes one archive boundary.
- **Skills and tools** come from `topic_tools` (the tools linked to this
  topic), each opening its page; one linked to a topic whose record is gone
  is named, with no page ([skills-and-tools.md](skills-and-tools.md)).

The **Knowledge** tab combines pull requests, shared web links and previews
with the other Links in newest-first order. Its Files shelf reads
`topic_files` in windows of up to 1,000 visible messages. It stops at
the first files, the start of the topic or four empty windows. If older
messages remain after four empty windows, **Check older messages** resumes
the search. **Show more files** also skips empty windows within that limit.

In **Notes, files and links**, a click previews the item immediately. On
desktop, double-click to use its **Open in window** action. Files that need
a download still download. On a phone, tap once and use the preview controls.

In a writable topic, hover over or focus a tile and choose **Discuss in
the Feed**. On a phone the speech bubble is in the preview header. This
opens a new dossier in Feed and keeps the current draft and recipients.
Pictures and files reuse their original attachment IDs. Pages and links
appear as chips. Each becomes a link with the tile’s name on its own line
below your words. Removing a chip removes its line. The tab remembers the
chips on reload. Without that local display information the draft shows
the named Markdown links as ordinary text.

On a writable topic’s Knowledge home, paste outside a field or dialog to
add material. Clipboard images take priority over any text representation.
They go through Add file as one batch. A single HTTP or HTTPS address goes
to Links. Other nonblank text becomes a topic Notebook page with the
original body and a selected title from the first nonblank line, up to 60
characters. Pasting in an editor or search field keeps its normal behavior.
A docked Notebook leaves paste available on the Knowledge side. While
renaming a page there, the title editor gets a full line below the controls.

The shared tray offers **Undo** for the new entry. It unsends only the file
batch’s message while Core still permits that, removes the saved link at
its returned revision, or deletes the new page at revision one. A link already
visible from a message or saved explicitly is kept. If a write or Undo fails,
the tray reports the problem. A rejected image batch leaves Files ready for
another paste. If a page creation is unconfirmed, pasting the same writing
again in that view retries the original request. Different writing can still
start another page.

Core's `topic_links` view takes a `topic_id`, an optional `cursor` from the
previous response, and a bounded `limit`. It returns `items` in descending
source sequence and in the order each message carries its links, with
`next_cursor` when another page follows. Items include `message_id`, `root_id`,
`seq`, `author_id`, `sent_ms`, `title`, `url`, `kind` and whether the source
is a `whisper`. Each URL appears once per reader-visible dossier.
`topic_first` marks its newest appearance in the topic, with `topic_title`
as the title for that scope. A bare repeat keeps the most recent explicit
link words in its scope, with `title_source_id` or `topic_title_source_id`
when those words came from a different message. Moves and joins resolve the root as it stands for
the reader. Whispers, withdrawn or removed messages, and messages agents
cannot read during an edit follow the source's access rules.

The derived schema 96 index stores the message sequence for ordered reads and updates on publication and on each saved edit.
The step up backfills the latest revision of each message. The step down
drops the index and leaves the messages and their revisions in place.
Kinds are `ARTIFACT` for Claude artifacts, `PR` for GitHub pull requests,
`PREVIEW` for local, tailnet and explicit preview or mockup routes, and
`PAGE` for a Theseus topic query naming a Notebook page. A Theseus topic
or message link never counts as a preview, regardless of its host.
Core supplies a PAGE's current title and in-app target when the named page
and topic are readable and agree about the page's scope. Its original URL stays
available for identity and deduplication. For international host
names, Core preserves the written authority so an older IDNA mapping cannot
change the destination. A Unicode spelling and its punycode spelling can
therefore appear separately.

On the phone rail sheet, hold a selectable dossier, Notebook page, file or
link and choose Select. Taps then add or remove rows from one section. Hold a
selected row to open its set menu. Done ends selection and leaves the rail
open. Escape closes the menu, then clears selection, then closes the sheet.

Folds are kept per section on this browser. A section takes its kept fold as
it appears, and stays as the person leaves it after that. The rail reads only while it is
on screen, and reads a place's messages and images again only when that topic
has moved on (its version), when one of its files changes, or after an
update gap. On an in-place return, the rail checks the reader's actor
changes through the opening checkpoint and confirms topic access before
showing a saved pair. A file-tag or carrier change drops the pair for its topic,
even when that topic is closed. Changes to the messages that supply Files,
Links and PRs also expire the affected pair. A missed update window drops
every saved pair before updates resume. Changes to the reader's workspace
access expire that workspace's saved pairs. Agent readers get fresh Files
reads on return because media carrier changes reach human readers only.
If Tools is temporarily unavailable, Files use their own access-checked reads.
The rail drops a topic's saved reads when access is lost. It shows beside the
page at 1181px and wider, as a panel from the
right between 761px and 1180px, and as a sheet from the bottom on a phone.
Below 1181px it opens from "Pipeline & pages" in the header, and Escape or a
tap on the dimmed page closes it. Beside it the outcome's name gives way
first; on a phone too narrow for both header buttons with their counts (320px,
with new messages in Build topics), "Pipeline & pages" goes to a line of its
own, inside the screen. At 320, 375 and 390px, with a count of one or two
digits on either, nothing in the header runs past the page's edge, in Chrome's
engine and Safari's. While it is open the page and the outline
under it take no keys, focus or presses, as under the outline's drawer. Its
arrows open and fold as the outline's do, without ⌘: → opens a folded
section or goes to its first row, ← folds an open one or goes from a row to
its section, and ← on a folded section goes back to the messages, closing
the rail first where it is open over the page.

Archiving a dossier from the feed uses a short flight into its replica in
the visible right rail. A swipe starts that flight from the released tab.
A closed dossier flies into its Dock row. If the destination
is outside the rail’s visible area, the flight ends in the window corner.
Without the rail beside the feed, an archived dossier slides out. The green
pull band fades on release and disappears within 120 ms. Reduced motion
applies the change directly.

In the Dock, ⌘↑ and ⌘↓ and the row menu's Move up and Move down use the
reader's personal dossier order. A closed dossier can move or serve as a
neighbor while it stays closed. An unavailable move stays in the menu with
its reason. Its shortcut says the same reason and briefly nudges the row
when motion is enabled.

A swipe in the Dock keeps the first surviving whole row or section in
place through the fold and refill, within the scroll range left by the change.
On a narrow screen or touch pointer, the right sheet scrolls through the
Dock, Notebook, Files and Links. With a fine pointer on a wider screen,
the rail keeps the Dock's capped list and wheel input continues into the
rail at either edge. The title popup keeps its own capped list.

The lower edge of a capped list fades when loaded rows extend below it.
The line underneath gives their count.
Press it to bring the first of those rows into view. After the last loaded
row, **Show N more** gives the number still to load. If only that button is
below the edge, the cue scrolls to it. The heading gives the total.

On desktop, drag a Dock row outside its rail section or title pop-up. A
small window outline follows the pointer outside. Drop it to open the
dossier's window at that point. The row keeps its feed or closed state.
Escape cancels the drag. The window opens the same dossier as its ⧉ control.

Drop a row onto another dossier in the same Dock to join the first into
the second. On a touch screen, drag from the folder icon. The rest of the
row scrolls as usual, and a horizontal swipe still works. ⇧⌘↑ and ⇧⌘↓
choose the dossier immediately above or below in the displayed Dock.
The grouped Notices row cannot join. The confirmation names both dossiers
and starts on Cancel. Join becomes available once the Dock has checked
both titles and the first dossier’s join revision. If a title changes or
someone joins and splits that dossier while you decide, open Join again.
Only confirming joins them for everyone here. ⌘Z undoes the join.

## Moving in place

Each page is one run of `app.mjs`, which keeps its state in its module. A move
between topics, Conversations, outcomes and Outcomes home goes like this:

1. The page's guard (`TopicNavigation.openTarget`) decides first, as it does
   for a load. Unsent writing that cannot be kept stops the move. Between
   topics the page starts its private saves and waits only for the local
   journal to keep the draft, reply target, images and pending submissions.
   A restored card reply that still matches its saved server copy needs no
   new local write for earlier confirmed saves. The guard checks the reply
   again before moving, including when Back restores it during a link check.
   A send can continue through this switch if the tab can recover the original
   submission and operation IDs. Other moves still wait for the send and
   private saves. Where the move waits (it reads
   the served build first, below), the guard's last look is asked again just
   before it is made. The shell's existing registered writing guards also hold
   this move, including Notebook device writes on pages without an editor registry.
2. On a matching build, an ordinary topic switch checks its combined opening
   before replacing the current page. The rail highlights the selected topic
   while the authorized page stays readable. After half a second, an Opening
   notice appears over the feed without moving it. Sending stays paused until
   the selected topic owns its editor. A send attempt reveals the notice at once.
   A newer choice cancels the older opening and takes its own guard. An
   unavailable combined view takes the separate-read path for the current
   choice. A destination access refusal stays on the authorized page. An
   expired session or a changed reader conceals that page as soon as either
   current opening read reports it, even while the build check is pending.
   The address changes with `pushState` when the move is admitted. Each entry
   the page makes carries its place in the page's history (`aimPlace`).
   A build read that cannot reach the server keeps the current page visible
   and names the destination in the Reconnecting notice when its title is
   available. The read retries with a growing delay. The move goes through
   the writing guard again once the server answers. Only a pending move probes, one
   request at a time, with delays up to four seconds.
   A newer in-app choice during the build check replaces the earlier destination.
   The latest choice goes through its writing guard before a load, including
   when the server returns with another build. If a history traversal moved
   away from the displayed entry, the shell waits for its return before
   opening the newer click. A newer Back or Forward takes its own entry.
3. The old run ends as an unload ends a page. Its `pagehide` listeners run,
   which stop its live feed, its saves and its recovery locks. Then every
   listener it added is removed. The shell keeps that record by wrapping
   `addEventListener`. Listeners on what the shell keeps are not the run's,
   except on the page's topic list, which the outline only holds for it.
4. The body's parts go back to how `index.html` drew them. The outline, the
   right rail and the drawer's backdrop stay as the same elements. The rail
   that holds the outline is never taken out of the page, so it keeps its
   scroll and its focus. The logo block above the outline and the rail's foot
   under it are put back as they read, including the account monogram,
   so the rail never grows shorter during the
   move: scrolled near its end, it would otherwise be pulled up to that end and
   carried past where it was.
   The retired run keeps finding its own elements by id, so work it still had
   under way lands there and never on the new page.
5. A fresh run of `app.mjs` reads and draws the new place
   as a full load would: its live feed, its read tracking and its New line are
   a new page's.

Where the focus goes follows how the move began. Return on a row of the
outline or the right rail keeps the keys in that rail, on the row drawn for
the place reached. A click or a tap on a row of the outline does the same
(item 462): before the row's own act runs, the outline's tree selects the row
as the keys would (`web/key-tree.mjs`, `selectOnPress`), so the page opens
with the keys on the row and no ring. ↑ and ↓ go on from it and → into
the messages. Keyboard focus draws a 2px ink outline 2px outside the full
outcome, folder or topic row, following its corners. Each adjacent control
keeps its own small keyboard ring. A press on a control inside a row keeps that
control's own way, and what a row opens itself, such as a pencil's title
line or the Reader on a waiting question, has the focus as after Return on
the row. On a phone the drawer closes as the page moves and shows none of its
rows then, so a tap there lands as a load does; the drawer opens again on the
row tapped until a move begun elsewhere (back, forward, a link in the
page) opens it on the place being read instead (the shell tells
what it keeps where each move began, `leaving`). A row the outline or the
right rail draws again takes the focus back wearing the ring the row that
went wore: a press in the right rail rings nothing, nor once its section draws
again (an Unstar, say). Any other move (a press or a tap on a row of the right
rail, a link in the page, back or forward) lands as a load does: as the move
begins, the rail lets go of the focus, and once the run is up it is on the
page's heading (`#main h1`, focused with no ring), unless the page has put it
somewhere itself, such as the Reader on a message's link. Otherwise the row
pressed would keep the focus, and the next key, even one that scrolls, would
ring it. The shell tells these apart by the last thing the person did, a
press or a key, by where a press was, and by whether the focus was in a
rail. A press on a row whose move goes nowhere, the place already being read
or a move the guard refuses, keeps the keys on the row in the outline, and
lands on the heading from the right rail (`shell.stayed`). ⌘Return on another place's row
moves to it as Return does, and once its run is up opens its New message box
(`shell.write`).

### What a move ends, and what it leaves

A run is `app.mjs` alone. Every other module is loaded once for the whole
visit, before the first run begins, and keeps its own state across every run,
which is why a visit stays on one build (below).
Two rules follow, so nothing a module remembers disagrees with what a move
ends.

- **A listener for the whole page is added as its module loads.** The shell
  ends only what was added once a run began. A module that keeps one listener
  for the page (the guard on picture buttons in `image-rows.mjs`, the tap that
  puts away "You replied at…" in `card-reading.mjs`, the reader of a phone's
  keyboard in `compose-bar.mjs`) adds it at load, never
  later behind its own note that it has, since a move would take the listener
  and leave the note. A native check compares the window's and the document's
  listeners after moves with a fresh load of the same place, after the same
  acts.
- **What a module keeps across runs is an answer, let go when the page says
  it is gone.** Thumbnails (`image-pick.mjs`) keep a picture only once it was
  read whole, never a read that brought nothing, whether it failed or a move
  cancelled it. A picture is let go as soon as none of its images is in the
  page, as the page says (`isConnected`, heard through a `MutationObserver`
  while any picture is kept), however its rows went. Each image reads its own
  bytes, through the run that drew it.

Back and forward to an entry the page made also go through the guard. If the
guard refuses, the page goes back to the entry it was on, by as many entries
as the person moved, and says why where the person is looking: in the rail,
and also in the Reader or the New message sheet when one is open over the
page. An entry from before this page, or a route outside these four kinds,
loads as it did before. Reload and copied links work because the
address is always the real one.

A move can come while the run before it is still on its way: a quick second
back, a back pressed before the page has drawn, a place chosen in the outline
or a link pressed meanwhile. None of these loads the page. The newest one
waits for the run, and the run takes it up, through its guard, as soon as it
is up. If the run has started on the place the address names by then (a back
and then a forward), there is nothing more to do. If the run cannot start, what
waited loads as it would with no feed page up. While a run starts, it renames
its own address only if a back or forward has not moved it on (`shell.rename`).

Every load the page decides goes through `shell.leave`: a route outside these
four kinds, a place chosen with no supported page up, an entry from before this page, a
new topic or outcome opened after its write commits. From the moment it asks
for the load, the page starts no read (`web/api.mjs` `depart`): a read asked
for then waits, unsent, and one the browser cancels as the load begins tells
no one and doubts nothing. The page it loads reads afresh. Safari's engine
begins a load a moment after the page asks for it and cancels what the page
started in that moment; the commit of the page's own write lands just then,
and the reads it started could lose the load itself, leaving the old page up
at its old address. A native check records every read and feed the page
starts and asserts that none begins once it has asked for the new outcome's
page, while a page that stays still reads a commit made elsewhere.

A load the page asked for can still be stopped, and then the page must read
and send as before. While one of the run's guards on leaving holds
(`shell.guard`: writing not yet safe, a reply on its way), the browser asks
the person before the page goes and the person may stay, so the page does
not hold its reads at all. Otherwise it holds them until it goes or is seen
to stay (`stay`): a back or forward it hears, or a fresh key or press of the
person's (who stopped the load). What waited is sent then. Two native
checks stay from such a load and stop one, and send a reply afterwards.

Each run owns what the rails draw for it. As a run begins, the rails forget
the place before: the outline knows no outcome as the one being read until
the run is up, and the right rail empties its sections and names only the
kind of place. Each run reads through its own handles. A read it asked for
that is still waiting for its turn when a newer run is up is never sent
(`Superseded`), and whatever it did read lands only while its run is still the
page. Which outcome is being read, which topic is open, and whose topic list
sits under which outcome are found again from the run that is up each time
the outline draws. The outline's own topic lists and an outcome's
Conversation are not any one place's, so they read through whichever run is
up when their turn comes.

On a full load (item 630), the first visible outline can reuse the last
confirmed outcome, topic and star rows from this tab. The tab keeps them
after a confirmed paint and on departure. The page checks the server's
instance, reader and authority, the People session marker and the reader's
outcome-list version from bootstrap before restoring them. A session or
outcome-list change discards the saved outline. The normal list readers
still run and update the existing rows in place. Fresh Core reads determine
access and supply current counts, ordering and continuations.

Each rail sequences its reads (`oneAtATime`). Foreground API reads also share
a four-request ceiling across the page and retained rails, below the backend's
one reader plus eight waiting places. The right rail keeps its background lane;
commands keep their command lane.

On an outcome home (923), the current topics start before the global outcomes
list. The same checked topic rows paint its cards, and one Conversation answer
serves both those rows and the outline shortcut. Team, wakes and independent
panels start together after the workspace answer. The outline's outcome list
also supplies Also waiting; its refusal and Retry appear in the main column.

Workspace and actor change keys refresh only the affected outcome-home lists.
The named global-list default is navigation, becoming visible, manual retry,
and relevant current-workspace or current-actor changes. Another outcome's
rename or creation appears at that next refresh, rather than on every commit.
Private-writing changes do not reread those lists. A failed refresh stays owed
until its views succeed; an access refusal hides the outcome's content.

### One build per document

A fresh run of `app.mjs` finds every other module already loaded, from the
build the document was opened on. After a deploy, a run of the new release's
`app.mjs` would call the old release's modules: the next release's Edit
called `start()` on release 76's `MessageEditWriting`, which had none
("writing.start is not a function"). So every module a document loads is of one build, and a
move to another build is a load.

- The server reads `web/` once as it starts and names what it serves with a
  stamp, a hash of those bytes (`aim_next/web_build.py`). A deploy restarts the
  server, so a new release is a new stamp. `GET /api/build` says it, without a
  session.
- A restarted server's session renewal already confirms its build. A hidden
  tab can use that answer to reload at its current address once the run is
  ready and its writing and navigation guards permit departure. Pending
  changes in topic and outcome settings, dossier names, and right-rail Links
  defer the silent reload too. A visible tab uses the next navigation to cross
  builds. A verified tab outline snapshot
  keeps the desktop rail's scroll offset with its rows, so the restored rail
  can draw at the same position before it reads again.
- The launcher prepares the index in the background from the startup
  snapshot after listener checks and the readiness announcement. Servers
  started directly with `serve_forever()` prepare it on the first page
  request unless the caller opts in with `warm_index=True`. A page
  request during preparation waits for that same document. Short session
  checks can proceed. The local and people listeners insert the current session
  token before applying gzip for clients that accept it. The response varies
  by `Accept-Encoding`, stays `no-store` and keeps the same script hashes.
- The startup archive groups the page's static imports into a shared module
  and keeps each original module URL available with the same exports. The
  server checks the source hash and module names against `web/` and limits
  the expanded archive to 16 MiB. A missing, stale, malformed or oversized
  archive falls back to the source modules. After
  changing a module, run `npm ci` and `npm run build` in `tools/web-bundle`
  to refresh the archive. The landing test checks the digest and uses the
  Python loader to verify that the server can serve `startup-app.mjs` at
  the build's stamped address. It reports expanded bytes and the module count.
- Pencil Search assembles its scope controls and results layout the first
  time Search opens. The Knowledge tab and Pencil Search fact cards load
  their module on demand. Leaving either surface or choosing another fact
  cancels a pending mount.
- Every module is served under its build, `/b/<stamp>/<name>`. `index.html`
  names its entry that way, so each relative import, including each run of
  `app.mjs`, carries the build. An import map before the
  entry sends an absolute address (`/api.mjs`, as a check imports it) to the
  same build. Before them, and before the page's stylesheets, where
  `index.html` names it, comes the page's boot (`web/boot.js`), written in
  whole, below: an inline script after a stylesheet would hold the page's
  parsing until the stylesheet came. The page's Content-Security-Policy allows
  those two inline scripts by their hashes.
- The server also accepts `/c/<stem>.<hash>.mjs` and `.js` paths, preserving
  subdirectories. The hash is the first 12 hex digits of SHA-256 over the
  current build’s uncompressed module bytes, including any startup archive
  replacements and chunks. Both listeners serve the same immutable bytes
  and gzip variants as the stamped path. Unknown or unhashed paths under
  `/c/` return 404. The page still uses stamped URLs.
- An address under another build is refused (404), and so is a module asked
  for with a query outside a build: the run of a page opened before builds
  were stamped. A module asked for plainly outside a build is still the file
  as it stands, for a document that is not a page.
- The page has one dynamic import for a fresh run of `app.mjs`
  (`in-place-navigation.mjs`). On a confirmed build the import uses
  `./app.mjs#place=N`. The fragment makes a distinct module for each run
  while the browser can reuse its immutable response. The run's existing
  bootstrap confirms the build before setting up the page. A different
  stamp or a refused session at this point loads the destination afresh,
  including when a deploy arrived just after the first build check.
  If the server answers the build check without a stamp, the run keeps the
  `./app.mjs?place=N` fetch and its existing fallback on refusal.
  If that import or the destination's bootstrap fails during an outage, the
  shell waits for a reachable server before loading the destination.
- A page whose `index.html` came from one server and whose modules are asked
  for once the next one has started (a deploy between the two) gets refusals,
  and one asked for while the server restarts gets no answer. Either way the
  module graph fails as a whole: none of it runs, so nothing is assembled from
  two builds, and the browser says so only by an error on the entry's script
  element. The boot hears that error and reads the served build. On another
  build it loads afresh. During an outage, boot says the page will finish
  opening when the server is back. It retries until the server answers, then
  reloads. If the build read answers promptly with the page's own stamp or
  without a stamp, boot offers Reload in the page's status line, which shows
  on a phone too. Device drafts are offered by the next load as usual. The
  boot is inline, so it needs no
  request of its own however the server is, and it acts only on a module under
  a build: a page that loads reads no build.
- Before a move, the shell reads the served build. Meanwhile the phone's
  drawer closes and the page is not ready (`data-ready`), since a back has
  already changed the address. The page stays up meanwhile, so the person
  can write on. The page's guard therefore hands the move its last look
  (`still`, from `TopicNavigation.openTarget`), and the shell asks it again
  once the build is read, just before the move (`shell.decide`). The look is
  the guard's own last check. It requires the same editors and submissions,
  no newer typing, attached images and no unprotected writing or send.
  On the document's own build the move goes in place while the look stands.
  If the read fails, the move goes the same way, and the refusal above is
  what stops a run of another build. If what the guard cleared has changed,
  for example words typed while the read was out, kept on this device yet or
  not, the page stays where it is and says why, as a refused move does: "Keep
  this page open until your writing and selected images are safely saved,
  then choose the topic again.", by the topic line and in the Reader or New
  message sheet when one is open. A back or forward is put back. A move that
  a newer choice took over stays without a word. On another build the place
  is loaded (`shell.leave`), so the new release's modules load together.
  While a guard holds (writing not yet safe), or what the guard cleared has
  changed, the page stays instead. It says "Theseus updated." with Reload, in
  the same places, and puts back a back or forward that found the new build.
  The visible page can fetch that build's immutable startup assets at low
  priority while the notice is open. Reload continues to use the ordinary
  browser navigation if the background fetch is unavailable or incomplete.
  Reload and a cross-build topic click both snapshot the two startup
  chunks' prefetch status before leaving. On actual departure the tab
  stores the target build, status, time and departing Navigation API
  entry ID in session storage. The next document removes this record on
  read. It uses it only within a minute of navigation start, for the
  matching build and previous entry. A restored page clears any leftover
  record on departure and cannot hand off the same build twice. A copied
  tab, unavailable storage or missing history gives an unknown result. See [opening observations](health.md#topic-opening-observations).
  Reload goes through the browser's own ask while the guard holds, and the
  box reopens with its latest unsaved text on this device, or with the
  saved writing if there is no local edit. An active tab keeps ownership
  of its work. Interrupted sends and files keep their recovery controls.

Native checks open a page on release 76 (`bb3a46da`), serve this build, move
once, and Edit; they move on one build and on another at 320, 375 and 390 by
touch and on a laptop, where the move to another build asks for no run of the
old one; they hold writing and press Reload, once Theseus has the words and
while only this device has them; they go back while writing in the open Reader
and in the New message sheet, at the same widths, and find the address put back
and Theseus updated said there; and they reload on one build with words on this
device only. On one build they type while a move reads the build, after a row
and after a back with the cursor left in the composer, with the device's copy
of the words kept and with it still being written. Each time they find the
page where it was, saying why, with the words in their box and no run asked
for, at 320, 375 and 390 by touch and on a laptop. Chosen again once the words
are safe, the move goes in place. On another build, words typed meanwhile and
kept on this device keep the page too, saying Theseus updated. They load a page
again with its modules held, its entry let through, and serve another build
before its imports go, on a laptop and at 390 by touch: the page loads once
more by itself and comes up with every module of the new build. They lose its
imports on its own build, and stop the server before they go: the page says it
could not open, with Reload, having loaded nothing by itself, and Reload brings
it up. A page with its modules held on one server, and one opened plainly,
loads once and reads no build.

## Known gaps

- Core records no pull request's state.
- Other routes still read some old hidden sections that supply their page
  context. Outcome homes share the outline's outcomes and Conversation answers.
- Waits in outcomes the reader cannot list are not in the outline's totals.
- A browser never unloads a module it has loaded, so each run's `app.mjs`,
  with what it held at the top level, stays in memory until the page loads
  again.
