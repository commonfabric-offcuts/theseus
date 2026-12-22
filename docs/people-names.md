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
