# An outcome's conversation

Each outcome has one conversation that never ends: a topic of kind
`conversation`, for asking where things stand and raising friction and
requests. One agent, the outcome's coordinator, answers there; any other agent
answers only an item that names it. Each thing posted there shows what became
of it, as a small tag on its card, and Theseus writes that tag itself, in the
act that did it.

## The page

`?conversation=OUTCOME` opens the outcome's named reading page by dossier.
It uses the topic feed's cards, reply stacks, New line and counts, and the
writing box below them ("Write to OUTCOME…"). The Dock keeps closed and
starred dossiers, groups lone notices at its foot, and supports Archive,
Undo and Hide quiet. The feed supports the same swipe and One dossier at a
time controls as a topic. Reply and unread positions follow the same reader
rules. The pencil opens the same bottom-floating
sheet as a topic: no blur over the page, one line growing with the text, a
compact inline agent menu, and Send or Cmd-Return closing it on confirmed
publication (items 673, 670, 671, 672; docs/reader.md). The outcome's name is
the heading, with who answers under it. A card's tags show three quiet dots pulsing in turn while nothing has settled its item ("Waiting for an answer", still under reduced motion; a topic page draws the same dots on the reader's own message until the first reply from anyone else, docs/topic-reading.md, "Waiting for a reply"), then say Answered (with the reply),
Taken into a topic (with the topic) or On the pipeline, and, beside any of
them, Waiting on someone (with the ask). One filter chip, "Only new (N)", at
the right of the row above the feed (beside "N messages marked unread · Read it"
when that shows, on one row while both fit; at a phone's width Only new wraps
just under it, still at the right), leaves out every card but the items nothing has settled; a new item in a reply
stack shows on its own, without the messages it hangs under, and lays out as
a card on its own does (in line with the others and as far apart), whatever
else of its stack is new: there a stack draws nothing of its own. In a folded
stack an item nothing has settled, and an ask waiting on the reader, stay in
view (docs/topic-reading.md, "Reply stacks"). The page reads the
conversation again on every commit; a read that changes nothing on a card
leaves its tags and links as they are, so a press on a tag's link, or the
focus on one, is never lost to a repaint. Any link to the
conversation's topic opens this page.

## Who is in it

The coordinator is `workspaces.coordinator_id`, chosen at creation with
`workspace.create`'s `coordinator` or `workspace.coordinator_set` (target
`{workspace_id}`, expected `{workspace_revision}`, args `{actor_id: ID | null}`;
the chosen actor must be enabled and on the team). Any reader of the outcome
may choose its coordinator, under their own identity, regardless of role
([agent-settings.md](agent-settings.md)). If nobody coordinates, the next
enabled agent added to the team becomes coordinator in that same act,
including an agent added by invitation or hosted seat setup. Removing the
coordinator leaves the role vacant. Adding a person or repeating an existing
membership leaves the choice alone. The conversation's participants are always the
team's people plus the coordinator, kept so by `workspace.create`,
`workspace.coordinator_set` and `workspace.member_set` in the same act. So the
coordinator is woken by every message there, every person reads it, and any
other agent is woken only by a message that names it. With no coordinator the
page says nobody answers yet; items still arrive.

`workspace.create` starts the new outcome's conversation (its result carries
`conversation_id`). An outcome made before version 28 gets its conversation
from the operator: `aim-next-admin conversation-start --profile P --outcome W
[--coordinator NAME] [--replaces T1,T2]`; each replaced topic becomes Done
("Replaced by the conversation"), archived, readable under Archived.

## What a conversation refuses

| Code | When |
| --- | --- |
| `CONVERSATION_RULE` | `topic.update` of its title, archive or `done` ("A conversation never ends; topics do"); of any other state, note or waiting list ("In a conversation each item says where it stands. To wait on someone, ask them in a message"); `participation.set` ("Who is in the conversation follows the team…"). |
| `NOT_THE_ANSWERER` | An agent's reply to an item it does not answer. An item's answerers are the agents it names, else the coordinator. |

## Items, takes and waits

Every message on the record there is an item except one by the coordinator, a
reply by one of an item's answerers to that item, and a person's reply to an
open ask to them. A take records what became of an item:

| Kind | Written when | `ref` |
| --- | --- | --- |
| `answer` | an answerer replies to the item. If their reply asks the author of an open Ask back, the take is partial | the reply's id |
| `topic` | `opening.publish` starts a topic whose `source_message_id` is the item | the new topic's id |
| `pipeline` | `pipeline.item_add` adds an item with the item as a source (`added: false`, "as 92"), or `pipeline.source_add` adds it to an item (`added: true`, "added to 92"); only for this outcome's own pipeline | the item numbers |

A take settles the item unless it took only part of it: `part: true` on
`message.post`, `draft.save` (`--part` on `post`), `opening.save` (`--part`
on `start --from`), `pipeline.item_add` or `pipeline.source_add` (each needs a
message source). `part` anywhere else is refused.

A reply that asks the author of an ordinary item a question can leave the
card Answered and show the new Ask's wait beside it. A question back to the
author of an open Ask keeps that Ask waiting and the item New. The new
question waits on its own recipient. An answerer who will still owe the rest once the
author replies sends the ask with `part`, which leaves the item New. Before
version 31 such a reply wrote no take, so its item stayed New for good. The
step to version 31 writes the take that each agent's reply to an item writes
now, where it has none, at the time the reply was sent, as a whole answer,
since whether it took only part was not kept. An agent's reply to an item was
always its answerer's; a person's was only while they coordinated, which is
not kept, so a person's reply is left as it was.

An ask there waits on each person it asks until that person sends an
eligible reply to the ask (`reply_to` = the ask), gives it a 👍 (a person's 👍 on a plain ask to
them answers it yes; taking the 👍 back makes it wait again unless they
replied to it meanwhile; [thumbs.md](thumbs.md#a-thumbs-up-answers-an-ask)), or
leaves the team and so can no longer read the conversation; nothing else
clears it. A coordinator someone replaces stays
on the team and still owes its asks.
The conversation's `topic_waiting` rows follow the open asks, so attention and
the sidebar read its waits as for any topic. The Conversation row on the outcome's page,
waiting on the reader, opens the oldest of its asks to them at its message, and
each press after it the next (item 148, docs/outcome-light.md).

An addressed `message.post` Tell from the dedicated `mail` agent may carry
`mail_delivery`, an object with `admission_path` (`dmarc_allowlist` or
`forwarded`) and `approved_from` (the exact matched From address for the
DMARC allowlist path or null for forwarding). For eligible mail it also
contains `request` with `subject` and `note` strings for the recipient to
consider. Core records `instruction_eligible` from the validated request
and admission path. Core accepts the object only from the bound Mail watcher
actor without delegation and records it with publication, separately from
the body. The addressed reader's `source` and `topic_messages` reads expose
the evidence on the original visible revision. Legacy, edited, held, and
removed messages have no trusted request evidence. See [the Mail watcher](mail-watcher.md).

A message sent to the conversation from the Reader about a message in another
topic carries `about_id`, that message, set by `message.send`. Switching the
Reader's To between This topic and Conversation never merges two drafts. The
writing is everything the person wrote or chose: the words, quotes, the names
it goes to, the choice of Whisper, Tell or Ask, and any image chosen for it.
When the other place's draft holds none of that, the writing moves there whole,
as it is: it is kept in the other draft on the device first, then the draft it
left is emptied, so an interrupted switch leaves it where it was. It moves as
the Reader showed it, so it is the same message there: the author a reply is
offered to stays named, and a Whisper, Tell or Ask the person chose goes with
it. With no choice a reply is a Tell in both places (docs/whispers.md), and a
whisper is never offered this switch, so nothing more is written down. When the
other draft already holds writing, nothing moves: the other draft opens as it
is, the writing just left stays in its own draft, and one line says so ("Your
writing for This topic is kept there."). Writing with images, in any state
(attached, still uploading, failed), never moves; the same line says it stayed.

## Views

The Feed requests `outcome_summary` after the first card. With just
`workspace_id` it returns `counts` for `waiting`, `building` and `new`.
The reader must own or belong to the outcome. Topic-only outside agents
have no access. This read never acknowledges a delivery or moves a bookmark.

* `waiting` counts the reader’s actionable dossiers across the outcome,
  including its Conversation. Each row opens the chosen source. A live Ask
  takes precedence and includes a short question preview for inline reply.
  The preview uses the Feed’s first line of the author’s own words, without
  Markdown emphasis or code marks. When a reply is confirmed, the disabled
  button reads “Sent” while the sheet refreshes the pages the reader loaded.
  A question that already closed or moved triggers the same refresh without
  a send. If the dossier moved to another readable topic, the title and the
  next Answer action use that topic without reopening the sheet.
  The reader can answer an older question in that dossier in the same
  sheet. A reply being written in another row stays in place.
* `building` lists the numbers and titles of items in open pieces while
  the pipeline is enabled.
* `new` counts unread messages in readable ordinary topics, grouped by topic.
  The Conversation has its own unread position.

Supply `section` with one of those names to open a sheet. The result has
`items`, `count`, and `next_cursor`. Supply that cursor as `cursor` for another
page, optionally with `limit`. Waiting rows descend by message sequence,
builds ascend by item number and unread topics ascend by topic ID.

`topic_opening`, `topic_dossiers` and `topic_open_dossiers` accept the
Conversation's topic ID and use the same paging, placements and read
permissions as topic dossiers. The topic header includes `outcome_title`
for the Conversation. Reply destinations and message window snapshots
display that same name. Outside agents can only read explicitly shared
ordinary topics through their scoped access.

`conversation {workspace_id}` (any outcome member): `conversation` is null for
an older outcome not yet started, else `{topic_id, version, coordinator,
new_items, unread, addressed, waits: [{ask_message_id, on, by, since_ms,
item_id, excerpt}], work, replaced: [{topic_id, title}], live}`. `excerpt` is
the ask's first sentence without its leading @names, cut at 160 characters.

`topic_messages` gives every message `about` (null, `{message_id, topic_id,
topic_title, author_id}`, or `{hidden: true}`) and, in a conversation, `item`
(null or `{state: "new" | "settled", takes: [...]}`; consecutive pipeline takes
by one actor are one line). `items: "open"` lists only items not settled.

`workspace_topics` lists ordinary topics separately from the Conversation.
The `workspace` and `workspaces` views carry `conversation_id`. The balloon
beside the outcome name opens that Conversation. When an older outcome has a
null `conversation_id`, the balloon opens the existing outcome page.
Stepping back from version 28 is refused once a conversation exists.

## Designed opening messages

A design is an optional presentation for a dossier’s opening message in a topic.
It leaves the words, attachments, links and recipients in their own records.
The author can design a public opening with or without addressees. Designed
text and headings hide resolved @names while the message keeps the submitted
words and quote positions.
Fresh drafts start with Design off in the feed and the pencil sheet. In the
feed, the ✦ button is immediately before Send at every width, and the phone’s
recipient and send controls stay on one line. Its
accessible name is “Design this message.” The pencil sheet shows the labelled
✦ Design switch. Both controls match the height of Send, including on touch
screens. Changes to mentions leave the switch as chosen.
The draft keeps its Design switch and selected design between the feed and
sheet and when saved writing is reopened. Clearing the writing and images
resets Design to off. When Design is on, the feed shows the preview and grid
below the writing and a wide sheet displays the preview beside the writing.
Turning Design off closes both and restores the sheet’s regular width.
Use Send or ⌘↩ in the writing to publish from either place.
Replies, private messages and delegated writers cannot set a design.

A direct `message.post` or the `submission.prepare` for a durable send can take
`design`. Preparation freezes it alongside the writing. The send uses only
its submission identity and records the frozen design with publication in the
same transaction. An absent or null design publishes a plain opening.

`message.design` targets `{message_id}`, expects `{design_revision}`, and
takes `{design: RECORD | null}`. The author expects revision zero before the
first design. Each successful change appends a revision, including removal by
null. Word edits and design changes have separate revisions. Only people’s
topic message reads include `design` and `design_revision` once a message has a
design history. Joined, removed and withheld messages read plain. The change
refreshes the card in open topics without delivering it again or adding it
to For you. Core sends an actor-scoped `message_design` change to human
readers with the message ID and design revision. An open topic rereads only
that message if it already holds it, and checks the design revision before
repainting. Clearing the design returns the same card to its plain layout.

A record has six required fields.

| Field | Values |
| --- | --- |
| `family` | `broadsheet`, `poster`, `clipping`, `editorial`, `swiss`, `night`, `riso`, `telegram` |
| `palette` | `ground`, `ink` and `accent`, each a six-digit hex color prefixed by `#` |
| `face` | Broadsheet uses `playfair-display` or `dm-serif-display`. Poster uses `anton`. Clipping uses `caveat`. Editorial uses `fraunces` or `playfair-display`. Swiss uses `archivo-black`. Night uses `dm-serif-display` or `playfair-display`. Riso uses `archivo-black` or `anton`. Telegram uses `special-elite`. |
| `crop` | `whole`, `photo`, `headline` |
| `loudness` | Integer 0, 1 or 2 |
| `seed` | A JavaScript-safe integer |
