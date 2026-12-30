# Current names in people and message controls

## Private topics and the People list

`dm.open` takes `args: {"person_id": "…"}` and an empty target. Two distinct,
enabled people can open a private topic. Either direction returns the same
`topic_id`, including on simultaneous first opens and retries. Send, drafts,
Asks and read acknowledgements then use their normal commands. Neither
participant can change the pair, rename, archive or move the topic, or
address someone outside it.

Schema 108 stores the ordered actor IDs and unique topic in `dm_pairs`.
The first successful open creates the reserved system outcome `w-people`
and its disabled system owner if needed, with no members. The migration
itself writes no rows to existing application tables.
It never appears in `workspaces`. Topic participation grants access only
to the pair's own topic. Topic headers, topic rows and For you places show
the partner's current name. The stored title joins both names with “ & ”.
The same step creates `author_messages` on `messages(author_id,seq)` for
person history. Downgrade refuses while a private topic exists.

Read `people` with empty arguments in the background after first paint.
The response has `instance_id` and `items`, up to 50 other enabled people
in actor ID order. They share an outcome membership or active topic
participation with the reader, or a private topic. Each row includes `id`,
`name` (up to 1,024 UTF-8 bytes), `initials`, the reader's `color` or null,
`dm_topic_id` or null, `asks_waiting` (awake Ask sources by this author)
and `new` (pending direct and subscription deliveries from this author
that count as New in topics the reader can still read). An archived topic
leaves the count unless the reader is a named recipient outside the outcome.
Personal marks do not create deliveries. Refresh separately when refreshing
outcome counts. The initial `workspaces` read does no People work.

## Private Messages on a person page

Once a pair has a private topic, its Messages tab reads `topic_messages`
with `direction: "before"` and the returned sequence cursor. Show the newest
page in ascending sequence, initially at the bottom. Prepend earlier pages
without moving the visible message. The conversation uses the ordinary topic
read marks and delivery receipts. Its New messages divider marks the first
unread message. Links to a particular message load its sequence directly.
If the latest message is the reader’s own withdrawn question, a link to the
latest message opens at the bottom without revealing that question.
The normal 300-record budget still applies. When a range has left memory,
More messages loads the missing records in the direction of travel.

The peer's bubbles sit on the left and the reader's on the right. Group
consecutive messages from the same author within ten minutes on the same
local day. A reply header, unread divider or missing range breaks the group.
A retraction keeps the words struck through with the retraction time below.
An incoming withdrawn question keeps its words and a withdrawal label. Hide
the reader’s own withdrawn questions. A status label ends a group. Clear the
unread divider when the topic releases its read marker.
Centre the day and time at the start, day changes and gaps of an hour or more.
The header identifies the other person in a pair. In groups, identify each
incoming run with the sender's name above it and initials at its end. Leave
the reader's own bubbles unlabelled. A reply count ends a run even if the
same person sends the next message.

Count distance by displayed messages, ignoring unrelated sequence numbers
and hidden asks. Repeat the parent as a small outlined bubble only from
three positions back, across a day or missing range, or outside the loaded
window. Select it to jump to the original. Once a distant reply is visible,
the original opens a list of its available direct replies in the loaded
window. Select one to jump to it. Building the list requires no history read.
Message actions and the registered writing session remain available.
The bottom composer sends to the other person,
including on subsequent sends. Shared topics keep their dossier feed.

## Person and shared reads

Read `person` with `{person_id, part, cursor?}`. The parts are
`waiting_on_me`, `waiting_on_them`, `activity` and `tells`. The response
includes `instance_id`, `person_id`, `part`, `items` and `next_cursor`.
Pages show up to 50 newest rows first. Pass the returned cursor back
unchanged until it is null. Activity and Tells scan up to 500 messages by
author per page, including rows the reader cannot see. An empty filtered
page can still carry a cursor to older rows.

Each row includes `seq`, `message_id`, `author_id`, `dossier_id`,
`dossier_title`, `topic_id`, `topic_title`, `workspace_id`,
`workspace_title`, `sent_ms`, a short `excerpt`, `read`, `is_dm`,
`go_ahead`, and an `audience` of `reader`, `everyone` or `others`.
`addressees` lists visible `{id, name}` pairs. Activity excludes the
private topic. Tells shows their named Tells to the reader, including the
private topic. Waiting rows include the existing `question` projection and
the response has the current visible Ask `total`. A sender still sees
outstanding Asks the other person snoozed, with the other person's timer
omitted.

Read `person_shared` with `{person_id}`. It returns `instance_id`, `person_id`,
`topics`, `outcomes`, `wikis`, `dossiers` and the count of each in
`totals` before the display caps. Topics are drawn from up to 2,000 recent
messages by that person and require visible writing from both people.
Each topic includes `id`, `title`, `workspace_id`, `workspace_title`,
`unread`, `addressed`, `needs_you`, `wait_counts` and its original
creator as `keeper` (`{id, name}` or null). Outcomes include `id` and
`title`. Current wikis include `id`, `name`, `topic_id` and
`workspace_id` and require outcome access. Recent dossiers where both wrote
are drawn from their latest 500 messages each. Each dossier includes `id`,
`title`, `topic_id`,
`topic_title`, `workspace_id`, `workspace_title` and `sent_ms` for their
latest visible contribution. Shared places exclude the reserved People
outcome. Each list is capped at 50 and the response stays within the summary
byte limit.

## People in outcomes and topics

The outcome Team and topic Participants panels display each actor's registered
name. The stored actor ID still owns membership, color, history and delivery;
changing a label never creates a second actor or transfers those records.

The add filter matches both ID and name. Clicking a choice submits its ID.
Return resolves an exact ID first, then a unique exact display name, ignoring
case and an optional leading @. Shared names show IDs for disambiguation and
require an explicit choice or ID. An unknown typed ID still reaches Core for
validation as before; a substring match never silently chooses someone.

A repaint updates names without replacing their choice/remove controls.
These changes cover the Team and Participants panels, including the latter's
color/name button, feed author badges, dossier author labels and Reader author
provenance. Recipient chips, their compact named summary, the conversation's
answerer choices, audience explanation and reply placeholder also show current
names. Ambiguous recipient names include IDs; all callbacks, drafts, eligibility
checks and sends continue to use IDs. A name repaint keeps held recipient and
remove controls intact. Message text stays as written. The new-outcome form's
datalist and quiet between-others lines remain outside this change.

Checks: `tests/ui_people.test.mjs` and the native header case beginning
"header renamed agent" (real click, Return, Core membership and participant
readback, composer labels and sending a reply to the original actor).
