# Links in messages, and clicking outside a pop-up

## Links in a message's words

Every surface that shows a message's or a Notebook page's words shows its web
addresses as links: the topic page's message cards and the line a reply quotes,
a folded message's line, Notebook cards, the Reader's source text, a Notebook
page opened on an outcome's page, the messages sent to the person by name, and
the message a new topic answers. `web/links.mjs` draws them.

- A bare address becomes a link only for `http://` or `https://`. An authored
  `[words](?query)` link may also name an existing place in this instance,
  under the route rules below. The words are drawn
  as text nodes and anchors, never as markup.
- An address ends at a space, an angle bracket, a quote mark or an ellipsis,
  and in a message's formatted words at an escape, as in
  `https://a.example/my\_page`, which links to `https://a.example/my`, or
  code. It holds brackets, as in `https://a.example/q?ids[]=1`. Whether a `[`
  opens a `[words](address)` is read before anything after it, by matching
  brackets as CommonMark does, so `[a https://a.example/x[b] c](https://d.example/)`
  is one link with those words and no address in them, while in
  `[see https://a.example/q?ids[]=1 now] tail` the `[` is words and the
  address is `https://a.example/q?ids[]=1`, as it is with no `[` before it.
  Sentence punctuation and the marks a line reads
  (`.,;:!?*_~`) at its end, and a closing bracket it did not open, stay
  outside the link, as GFM leaves them, so `~~see https://a.example/x~~` is
  struck words holding a link to `https://a.example/x`. A letter, digit or
  other part of a word straight before an address or a topic's id runs it
  into a word; punctuation, a mark among it, does not (`web/characters.mjs`
  says which is which, for the marks too). An address the browser cannot read
  is words to the end of its run.
- A topic's id after a mark is a link as an address there is, so
  `snake_case_t-…` links the id once its name is known, as GFM would link an
  address there; whether an id run on from a word by `_` should stay words is
  the product's call.
- An excerpt may have cut an address short, so on an excerpt an address that
  runs to its end (or to the ellipsis that ends it) is left as words. A
  folded message's line shows the message's first line, so it counts as cut
  only when the message is an excerpt whose first line is also its last.
- A link to one of this Theseus's own places (Outcomes, an outcome, a topic,
  an outcome's conversation or pipeline, a pipeline item) on the same origin
  opens here, through the page's navigation, which keeps
  writing as any other move does. Any other link opens in a new tab with
  `rel="noopener noreferrer"`.
- Clicking a link only follows it: it does not open the card it sits on, fold
  or unfold a message, or light a passage in the Reader to quote. A
  Shift-click on a link in a card's words is the browser's, which opens it in
  a new window; it does not grow the card's lit passage, from the passage lit
  or from words selected before the link.
- A link written as `[words](address)` shows the words and goes to the
  address as written, whole: brackets that close inside it (as in
  `https://en.wikipedia.org/wiki/Markdown_(disambiguation)`), quote marks and
  closing punctuation are its own, and none of a bare address's endings
  apply. An escaped bracket in it is that bracket as written, neither opening
  nor closing it: `[a](https://a.example/x\)y)` goes to
  `https://a.example/x)y`. Its words end at the `]` that closes its `[`, brackets in between
  balanced, and may hold bold, italics and code, but no other link; an
  address with a space in it is no such link, and nor is one with no words. When the target is no address,
  the brackets that would end there, and any inside it, are words. A link written this way to a
  topic keeps its words; it does not show the topic's name.
- Writing stays plain text: nothing becomes a link while it is written.

An explicit local-file reference such as `[the plan](</path/file.md:28>)`
shows its label with the complete destination as its title. A plain primary
click copies that destination, including its line, and briefly shows “Copied”
after the clipboard accepts it. If copying is unavailable or refused it says
“Could not copy”. The label stays selectable and opens nothing; selecting text
or using a modifier does not copy. This applies wherever messages, Reader
passages and Notebook Display pages/cards render these references. `~/` and
`file:` destinations are copied as written, without resolving a filesystem
path.

## Links in Wiki facts

Wiki fact text and values show bare web addresses and authored web and
Theseus links. A link keeps its own label, even if the label or address
contains a marked page name. Outside links, page names still work as before.
Activate the surrounding text to inspect the fact. A fact made up entirely
of links has a separate **View fact** button. The stored text keeps its
original spelling for editing.

## Written query links and topic names

Use `aim-next link ID` to copy Markdown for a message, topic, Notebook page,
Wiki, Wiki page, or fact. Add `--url-only` to print just the address. The read-only
`internal_link` view takes `{kind, id, revision?}` and returns `{link, title}`.
The kinds are `topic`, `message`, `page`, `wiki`, `wiki_page`, and `fact`. Only a Notebook
page (`page`) takes a revision. `aim-next note link PAGE` also supports Notebook
revisions.

The read-only `id_links` view takes `{ids: [...]}` with up to 50 distinct
spellings. Use `m-`, `t-`, `n-`, `wiki-`, `kp-`, or `k-` followed by 8 to 32
lowercase hexadecimal digits. Malformed inputs and oversized batches receive
`INVALID_ARGUMENT`. The result contains `instance_id` and an `items` list in
first-seen order. Each row has the original `id`, its `full_id`, and the
`kind`, `link`, and `title` used by `internal_link`. Repeated spellings appear
once. Core removes duplicates and checks the distinct count before opening
the read transaction. The full ID and its abbreviations are distinct spellings.

Core checks a full ID directly. For an abbreviation it reads at most two
matching keys in that kind's index. Only a unique match proceeds to the
same access check as a full ID. Missing, ambiguous, and unreadable IDs
all leave no row, including when only one of two matches is readable.

Wiki Home uses `?topic=TOPIC&wiki=WIKI`. A Wiki page uses
`?topic=TOPIC&wiki=WIKI&page=PAGE`. The topic must own the Wiki, and an
explicit page address must name one of its current pages. For a page with
multiple Wiki memberships, Core picks a readable current Wiki in the page's
origin topic first, then its origin outcome, then the lowest Wiki ID among
the remaining memberships. The reader needs access to the Wiki and the
page's own outcome. Retired pages and pages with no readable current Wiki
refuse link generation. Restoring a page makes its existing address usable
again.

To check an exact Wiki route, pass `topic_id` with kind `wiki`, or both
`topic_id` and `wiki_id` with kind `wiki_page`. A readable current destination
returns the canonical address and its title. Core returns `PAGE_RETIRED` only
for a retired page after confirming access to its origin and its membership
in the named, readable Wiki. Unknown, unrelated and unreadable destinations
return `FORBIDDEN`. These refusals carry no page title or facts.

On send and edit, Core checks that the writer can open named links and bare
web addresses to internal places. People can share such links in a topic with
other readers. Each reader needs their own access to open the destination.

For an agent's public message, Core checks the explicit addressees. For an
unaddressed agent message, Core checks the active subscribers. An edit uses
the original addressed deliveries. If there were none, it uses the original
subscription deliveries whose readers are still active in the same
participation epoch. An agent's whisper checks its private recipient.
Delegated sends use the writer's kind to select the rule.

Core stores a root query written as `/?…` in portable `?…` form. An invalid
destination or one that a required reader cannot open refuses the write
with `LINK_UNOPENABLE`. The refusal names the recipient when the writer can
open the destination. Core recognizes the configured listener origins in the
browser and CLI. Outside URLs stay as written without a network request.

An explicit link such as `[The smoke checks](?topic=Landing&page=n-…)`
opens here. Targets starting with `?` or `/?` use the same in-place navigation
and must name a complete, unambiguous route this page already supports. Other relative paths, protocol-relative
addresses and non-web schemes stay words except where the explicit local-file
reference rules above apply. Dossier cover stands and an item
record's description admit these explicit links too, keeping other text and
formatting marks literal. Notebook Text remains a writing field; rendered
Notebook words in the Reader, Cards and sheets follow the same link rules.

A topic name in such a route is compared without regard to case against
complete titles in the current outcome first, then the reader's other
outcomes. Conversation, done and archived topics count too. More than one
match at the chosen scope or an unknown name refuses the move with an
explanation; no match is guessed. When lookup cannot confirm a destination,
the route as written follows the existing navigation and writing guards.
Only authored query links request click-time name lookup; generated routes
and full web addresses keep their existing path. A standalone Cards page uses
its Notebook owner's outcome as that context. With no known outcome, names
are sought across readable outcomes. Names are read afresh when followed.

For a named topic/page link, the page's recorded Notebook owner decides
where it opens, even if the written topic label is stale. Revision, message
and oldest-unread route rules still apply. Id-based links keep working;
Copy Link continues to produce full addresses with ids.

## IDs in a message

Write a complete ID or its prefix with 8 to 32 lowercase hexadecimal digits.
An ID stands alone between spaces or punctuation, including parentheses.
A letter, digit or dash touching either end prevents a match. An ID inside
code, a web address or an authored Markdown link keeps its original role.

A reply or folded preview checks the original text before shortening it.
A link must match the complete ID at the same place in that text. When
the available excerpt might end inside code or a link label, IDs in that
span stay plain until the missing text is available.

A bare ID stays plain text until the reader can open it. Core resolves
distinct spellings together with the background `id_links` read, up to 50
per request. The page shares pending reads and remembers the result for
each spelling, including an omitted result. Missing, ambiguous and
unreadable spellings stay plain. After a failed request the next drawing
can retry. Starting a new session cancels outstanding lookups and clears
the previous reader’s results. If the answer arrives while the ID is
selected, the name appears after the reader clears the selection.

| Prefix | What the link shows |
| --- | --- |
| `m-` | The named dossier’s name for its opening message, otherwise “Message in” and the topic title |
| `t-` | Topic title |
| `n-` | Notebook page title |
| `wiki-` | Wiki name |
| `kp-` | Wiki page name |
| `k-` | Fact subject |

The link opens in place by pointer, keyboard or touch. Its title holds the
written ID. Copying or quoting a selection in the message card or Reader
uses the original spelling, even when the selection covers only part of the
displayed name.

A web address for a topic still shows the topic name when known. A message
address shows “Message in” and the topic name. This name comes from the
open topic, the topic list or a background topic read kept for the page.
In the feed, a topic address without an authored label shows the known
name immediately, or “topic”, “message” or “notebook page” until the name
arrives. An automatically generated dossier heading may reuse that read.
A complete bare topic ID already named on the page can show its name as
plain text while Core checks access. It only becomes a link on confirmation.
If Core omits the ID, both the body and the generated heading return to
the written ID. Inline code and authored Markdown links keep their own
wording even when a separate address on the line receives a name.
Other surfaces keep showing the address until the name is known. The feed
keeps the reading position as names wrap and waits for the reader to clear
a selection before replacing a selected label or heading. Selecting even
part of an automatic label in the body copies and quotes the whole written
address or ID. A rich paste links the complete name (or the address while
the name is unknown). An unconfirmed ID pastes as plain text.

## A message's link

`?topic=T&message=M` opens topic T with message M in the Reader; when T is an
outcome's conversation it opens the conversation page, as any link to that
topic does. Once it is open the address names the page alone, so reloading
does not open the Reader again. The Reader reads the message as any opening
does, so a whisper opens only for the two people in it: anyone else who
follows its link sees the message is not available to them, with nothing of
its words. In a message's words such a link opens the message in the Reader: in
place when it is in the open topic (from the Reader's own text, stepping as
the arrows do), else by opening its topic.

On the people listener, this also applies after signing in with a passkey.
The full address survives a reload until the Reader opens. While it is
opening, the page shows **Opening the linked message…** in place of the
message list.

A copied link names the instance's tailnet origin when it has one (the
bootstrap's `links.origin`), so a link copied on the Mac opens on a phone. A
link naming either that origin or the page's own is one of this Theseus's
places.

The left outline can carry a starred dossier's identity along with a
selected message using `?topic=T&message=M&land=only&star=R`. The page
checks that M still belongs to root R before selecting the card, including
in a closed dossier. Copying the dossier link still names the root.

## Waiting on you

A Wheelhouse Ask and its Open action link to `?topic=T&message=M&land=ask`.
The dossier shows and focuses message M, even when the Ask is an older
reply. The reader's saved fold stays unchanged. The topic name beneath
the title still opens the topic itself.

Saved `land=cover` links still fold the dossier for that visit and focus
the Ask on its cover or its visible card. If the Ask has been answered,
these links still go to the dossier without opening the Reader.

## A topic's oldest unread message

`?topic=T&at=unread` opens topic T at the oldest message still unread for the
reader (item 613). The left outline uses this destination when no Ask is
waiting on the reader. A named Ask uses `?topic=T&message=M&land=waiting`.
When the row has only the count, `?topic=T&at=waiting` resolves the wait on
arrival. A clear row uses `?topic=T&at=latest` to reach the newest message.
An `at` destination cannot also name a message or Notebook page.

## A Notebook page's link

A Notebook page has a link of the same family, naming its Notebook's place
and the page, and, for one revision, that revision:

- `?topic=T&page=P` opens topic T with page P of its own Notebook in the
  Reader, as the page stands; `?topic=T&page=P&revision=N` opens revision N.
- `?workspace=W&page=P` (and `&revision=N`) opens outcome W's page, with page
  P of the outcome's Notebook open in place below its lists, as its row
  opens it there.

Once it is open the address names the topic or the outcome alone, as a
message's link does. As it stands is read through the `memory_current` view
([notebook-pages.md](notebook-pages.md#core)); a revision that does not exist,
or a page the reader may not read, is refused and nothing of it is shown. A
page and a message are never named together, and a revision only with its
page (a positive whole number).

In a message's words such a link is one of this Theseus's places. Pressed on
a topic's page, a page of that topic's Notebook or of its outcome's opens in
the Reader in place (from the Reader's own text too); pressed on an outcome's
page, a page of that outcome's Notebook opens in place; any other opens its
place. A link to a page in a topic's Notebook shows "Notebook page in" and
the topic's name; an outcome page's link shows its address.

The Reader's ⋯, on a Notebook page, offers Copy Link (the page as it stands,
so it keeps opening the latest revision) and Copy Link to Revision N (the
revision shown), naming the tailnet origin as a message's link does. An
agent prints the same link with `note link ITEM [--revision N] [--origin
URL]` ([agent-cli.md](agent-cli.md#notebook-pages)). It also offers Open as
cards, the page as a deck at `?cards=ITEM` ([decks.md](decks.md)), which a
page opened in place on its outcome's page offers too, to someone who may
write the page; such a link in a
message's words opens here as well.

## A message's menu

Every message on the topic page has a ⋯ button on its bar, the one bar that
shows over a lit message (docs/interaction.md), beside Pin when available. It opens a
short menu, and a right-click anywhere on a message (its card, or a folded
message's line) opens the same menu where the pointer is; on a link or a
selection the browser's own menu stays. On a phone a tap lights the message
and the bar's ⋯ is one more tap. Reply, Edit and Ask for update address that
message. Star changes only its own star, even on a dossier's opening message.
Open in Reader reads the message. Quote in starts a new dossier here or a
new topic from that message. Only a joined message offers a direct Split back
out. On a reply, File its dossier to wiki… (⌥K) names the containing dossier
in the filing sheet before confirmation. Other message actions include

- Copy Link puts the message's link on the clipboard, naming the message's
  own topic (in the Reader, a message from another topic names that one), and the ⋯ says
  "Link copied" until the next press lands, a key is pressed or the light
  moves to another message, so a press on the ⋯ itself still opens its menu.
  Where the clipboard refuses, the page gives the link to select instead.
- Mark unread, or Mark read on a message marked unread, for a message by
  someone else. Mark read places the New line afresh, as the Reader's button
  does. A card never opened may have a mark the page has not seen; a refusal
  that names its revision is answered once more at it.
- Edit, on a message of the person's own while the topic can be read and its
  outcome is not reached. The message opens for editing in place. Everyone
  sees the new words marked "Edited" (docs/message-edit.md).

Dossier and card menus start with Reply and the icon row. When available,
Mark done (⇧⌘→), Archive and Close or Put away come next, followed by Snooze
or Withdraw question. Quote in and Open in precede Show as, Pin to top, Tags…,
File to wiki…, Move dossier to and Update cover. Other actions follow, and
Move to Trash and Retract or Unsend finish the menu. Close and Put away
display “· or swipe right” in the menu. Show as offers Cards and Chat side
by side, with the dossier’s current view selected. Choosing it again closes
the menu and leaves the saved view alone. Mark done applies to the whole
dossier, even on a reply. A
floating card keeps Mark done when its dossier leaves the feed. A
right-click on a floating dossier window’s header opens the dossier menu,
including Archive, Trash, Tags, moves and the picker for joined sources.
Tab and Window open the dossier link and close just that floating window.
The card inside still has its own message menu.

An expanded dossier or cover pin offers Mark done in Pin actions, after
Ask for update when present. Marking the dossier done keeps the pin.
Undo restores the dossier’s previous place. Unpin remains separate.

The Reader’s ⋯ keeps dossier settings out of the message menu, even
on an opening. Start a new dossier quotes the full message and its link in
the existing New message composer. In the Reader it also moves the reply text and its
effective audience, only when both drafts can safely make that move. The feed
offers Show full message. The Reader adds Quote selection and layout.
Edit on the person's own message turns the Reader to its edit mode in
place, and back to the message when it ends, the focus on its ⋯.
The Reader offers Wide layout or Stacked layout where the
window is wide enough to choose. While a message is edited, ⌘↑ and ⌘↓ step
nowhere and Escape leaves the edit, its writing kept on the device for the
next Edit. Up and Down move through a menu, Escape
closes it and gives the focus back, and a press outside or a scroll that
moves what opened it closes it.

Every item of every menu shows a small glyph before its words: a message's ⋯,
a right-click, a dossier's menu, the phone's two sheets, the Reader's ⋯ and a
pipeline item's ⋯ (items 602 and 601). The glyph is a line drawing 18px square
in the words' own colour, on their middle, and is silent to a screen reader,
which hears the item's words. One meaning keeps one glyph in every menu (`web/glyphs.mjs`): an item
that does what a button on the page does takes that button's own drawing, so
Move below More shows the Reader's archive tray, and Edit, Edit page and Rename
the pencil of the topic's New message, Open its record the box with an
arrow of the Notebook sheet's Open as a full page. Reply appears first in the
dossier menu and uses the title bar's Reply glyph. The rest are drawn once, in
the same style; tests/menu_glyphs.mjs lists the glyph of every item by its
words, in every state the item has, and the approved drawing of every glyph.
The checks read what each glyph draws, not only its name: a drawing changed or
swapped with another, a borrowed glyph cloned from any control but the one
named, and a character such as Quote selection's ❝ that leaves no ink each
fail. A menu item that names no glyph, or one nothing draws, opens no menu.

## Clicking outside a pop-up

A click or tap outside a modal pop-up, on its backdrop, closes it the way its
× and Escape do (`web/dismiss.mjs`). The Reader, Topic settings and the
Check recovery dialog all close this way. For the Reader that close keeps the
unsent writing, quotes and images, waits while a save is running, returns the
focus to what opened it, and never sends; when the close is refused (an image
still being chosen, or writing this device could not keep) the Reader stays
open and says why. Check recovery returns focus to its opener, just as Close
does. Topic settings returns focus to the menu’s control. On a phone
the Reader and Topic settings fill the screen, so nothing is outside them. The
color picker, which is not modal, already closes on a press outside it.

Only a press that starts and ends outside counts. A selection or drag that
starts inside and is let go outside does not close the pop-up, nor does a
press that starts outside and ends inside, nor a press with any button but the
main one. A press that closes a smaller pop-up open inside a modal one closes
only the smaller one.

The emoji picker, the author pill's agent card, message menus and a cover
window's More menu close as an outside pointer press begins. That press and
its click belong to dismissal. A second press can activate the control
underneath. Escape closes the open popover and restores focus to its opener.

## Personal tags on saved Links

Use **Tags…** in a saved Link's tile menu or press Alt+T on the tile.
The tag glyph shows the number when there is more than one tag. The
tile's accessible label and its menu list all the names.

A person can call `stack.tag` with `target: {workspace_id, link_seq}`,
`args: {name, applied}` and the expected `tag_revision`. Use the `seq`
from `workspace_links` as `link_seq`. The same scope and sequence in
`dossier_tag_names` identify the assignment and its revision. Link previews
without a saved row have no tag assignment.

Equivalent navigation addresses share one tile. The latest update wins,
with the saved sequence breaking timestamp ties. The winner owns the
visible tags, and a removed winner hides the tile. Changing the winner,
removing or restoring it and changing outcome membership settle marks
and counts in the same transaction. The person's Links read includes
their marks, and the tag counts once in the outcome picker and once in
each readable topic's Tags panel.
The navigation comparison follows current browsers' non-strict domain
handling for saved ASCII hosts, including older stored spellings. Existing
rows keep their exact write keys. [URL Standard](https://url.spec.whatwg.org/#idna)
