# Dossier covers

A dossier is a folder: its first message is the tab, and its replies are the
sheets. Its cover is the folder's first sheet, right under the tab, and it
answers what the outcome's owner opens a dossier to learn: where it stands,
what waits on them, and what it produced. An agent working the dossier writes
the cover and keeps it current. The owner reads it first, and the messages
fold under it as they always have.

## What a cover holds

A cover holds its standing words, waits and payload. It can also hold actions and ordered sections.

- **Where it stands**: at most 32,000 characters, including line breaks (913). LF
  separates lines and stays a line break through command, storage and the
  shared cover sheet (item 769). CRLF becomes LF: the CR is folded with the
  other whitespace on its line. Within each LF-separated line, whitespace
  folds to single spaces as before; outer whitespace is trimmed, and an
  all-whitespace value clears the field. Interior blank lines stay blank.
  Single-line values keep their existing normalization and look. These are
  plain words: no label parsing, Markdown or inferred historical breaks.
- **What waits on the owner**: at most four things, each with its default,
  the thing that happens if the owner says nothing. A thing that waits is at
  most 300 characters, and its default at most 200.
  A manually written wait may name its source `message_id`. Its pill opens
  that message when readable, otherwise the recorded `ask_id` of an ask-backed
  wait when readable, otherwise the dossier's root. Omitted or null adds no
  source and existing records are never backfilled. For you shows the cover
  writer, the manual wait and its default, even after the owner accepts a
  separate payload. The source still determines which message opens and
  whether the reader can thumb it. A new manual wait cannot explicitly link
  to the waiting reader’s own message. Send that reader an Ask instead.
- **Actions**. A cover writer can replace the ordered list of up to four
  actions with `aim-next cover ROOT --actions FILE`. The file contains a
  [JSON array of definitions](agent-cli.md#cover-actions). For example,
  `[{"id":"share","text":"Send the draft","owner":"agent-b","risky":"This emails the draft to everyone on the review list."}]`.
  An action ID is unique on this cover and has up to 64 letters or digits
  in ASCII, dots, hyphens or underscores, starting with a letter or digit.
  The owner must be an enabled agent ID. The label (`text`, up to 80
  characters) and optional warning (`risky`, up to 200) each take one
  nonempty line. Omit the warning for a routine action.
  Use `--no-actions` or an empty list to remove all actions.
- **The payload**: a deliverable for the owner to accept, in at most 500
  characters, and the message of the dossier that delivered it. To close a
  dossier, use `--stands` or `--settled` with `--no-waits`. A payload may carry a link
  (http or https) and a kind: answer, decision, preview, page or release. A release
  payload shows its release text and link without waiting for the owner. The
  owner can still accept it on its message. A verified release card used as
  the delivery or linked from the payload supplies its Live status.
- **Hero picture**. Use `aim-next cover ROOT --hero-from MESSAGE` to choose
  the first available verified picture on a message in this dossier. Use
  `--no-hero` to clear it. The corresponding `stack.cover` field is
  `hero_from` (message ID or `null`). Omit it to leave the choice alone.
  The cover remembers the source and the selected media ID. Each reader
  gets `hero: {message_id, image}` only while that picture is still
  available to them on that message. Removing it does not select a
  replacement. The picture opens from Deep dive. A matching payload
  picture appears there once, with the payload text and actions kept below.

A cover with every field clear is no cover, and the page shows none.

### Visual parts

The authenticated `visual_parts` view with empty arguments returns the
ordered `parts` registry. Each part has an `id`, `title`, `data_shape`,
`presentation`, `when_to_use`, and `example`. Covers, wiki, Wheelhouse,
For you, CLI help, and cover quality checks can use this same read.

Send `workspace_id` to also read `usage` for yourself, or send that ID and
`actor_id` to read a writer's usage as the outcome owner or coordinator.
The read requires membership or ownership of the outcome. It provides
`workspace_id`, `actor_id`, and `counts` keyed by part ID. Counts start
with writes recorded after this feature is installed. A committed public
cover revision counts each visual part the writer supplies at most once.
Writing a nonempty section again counts its parts. For an update to the
Now/Next strip alone, `stack.cover` accepts `steps` with a `now` or
`next` line, or both. CLI cover edits and checked replies use this patch.
The patch credits the updated table when it renders as a strip. Literal
Stands words around a complete HTML fence add no Markdown part usage.
Untouched sections, cleared parts, note-only revisions, automatic changes, and
whispers add no usage. Replaying a command keeps its original count.

When an agent writes three or more comparable readings or labeled rows in
plain cover prose, the CLI can suggest a Chart or Status table on stderr.
Use `aim-next cover --parts` for the registry and examples. The suggestion
is optional. It neither edits the cover nor counts as using a part. A part
already on the cover suppresses the suggestion.

### Weekly phone review

Once a week, pick active topics from the outcome. Rotate topics to sample
different writers. Run this from the checkout with your own bound profile,
repeating `--topic` to include more topics. A hosted seat can use its
`--broker` socket in place of `--profile`.

```sh
/usr/bin/python3 -I tools/cover_review.py --profile "$PROFILE" --topic "$TOPIC" > week.json
```

The bound `cover_review` view takes a `topic_id` and returns the workspace,
a flag for more pages, and only the root ID, revision, writer and action
type for each public cover with a recorded writer on the first Feed page
(up to eight dossiers). It skips archived topics. Sampling hands over no
message words or pictures, so it leaves Unsend available. Open each link in Theseus to locate the
dossier. Close the Reader and inspect the cover from its top at **390 × 844**
CSS pixels without scrolling or expanding anything. Fill in three fields
in each review.

- Set `visible` to `true` if the first open wait, including a preview
  awaiting the owner's acceptance, is readable in that first screen.
  Check Now when there is no wait. The worksheet counts a Now row with
  work in any detail column of a Slot strip. A chart or literal example
  supplies no action. A missing target scores zero for visibility.
- Set `plain_english` to `true` if you can tell what happened and what to
  do next without decoding internal names. Otherwise use `false`.
- Set `faster_part` to `chart`, `timeline` or `status-table` if one would
  tell the story faster. Use `none` when the current form works best.

```sh
/usr/bin/python3 -I tools/cover_review.py --profile "$PROFILE" --topic "$TOPIC" --scores week.json
```

Keep the same topics. Refresh the sample if a reviewed cover moved or
changed. Each true answer and `none` earns one point, up to three. Review
the lowest scores with Designer first. Share a specific improvement with
each writer in the relevant dossier, then compare next week's sample with
this week's. Use the outcome's cumulative part counts as context. A null
count means the reviewer lacks access. The helper sends no messages and
installs no schedule.

### Cover changes in the Record

`aim-next cover ROOT --expected 2 --what "Checks passed" --note "Verified both browsers"`
keeps a short plain-text note with the new revision. The note is at most 300
characters after whitespace is folded. On a dossier with a recorded cover,
`cover --note` can record a correction without changing the cover's fields.
A write that only repeats other fields and has no note keeps its revision.
Restating a nonempty section records a new revision, even when its Markdown is
identical. The Record labels the restated sections alongside fields whose
words changed.

Core stores the note and the names of fields that actually changed in the
same immutable act as the cover. This adds no message, delivery, unread
mark or reply count. Older revisions derive their changed fields from the
preceding revision when it is available. For the registered day cover, Core
keeps the newest 50 automatic revisions, all authored revisions, cover
citations in published replies, saved drafts and recoverable submissions,
and archived readers’ comparison revisions. Saved and prepared replies keep
their cited versions when the dossier moves to another topic. Core removes older unneeded
automatic revisions in small batches. Where a retained revision's
predecessor has expired, the detail shows the words available for that
revision and reports that the previous revision is unavailable.

Opening a closed dossier's Record calls `dossier_cover_revisions` with its
root `message_id`. The read returns `topic_id`, `root_id`, and a bounded
page of `items` with `revision`, `at_ms`, `by`, `changed_fields`, optional `note`, and optional
`restated_fields` naming sections written again with the same words. The latest revisions are first. An optional `cursor`
loads revisions strictly before it and `limit` sets the page size up to
40. Readers can choose to load the earlier revisions via `next_cursor`.
Only readers of the dossier can read its revisions. The Record shows them
under a single folded **Cover changes** heading at the top of the Record.
The folded heading gives the loaded count, time range and writers. A plus
after the count means earlier changes are available.
Opening the heading shows the dated changes grouped by writer. The reader’s
choice stays with the dossier for the visit. The heading uses the revision
list already fetched by the Record. Earlier pages and individual change
details still load when the reader requests them.

### Ordered sections

A cover write can add `sections` as an object with any of `why`, `what`,
`how`, `when`, `who`, `where`, `settled`, and `log`. Each section holds short Markdown
such as a sentence, list, or table. Line endings become LF. Indentation and
trailing spaces keep their Markdown meaning. All sections together may
contain up to 32,000 characters. Each supplied key changes that section.
Null or blank words clear it. The same cover revision fences the whole write.

```sh
aim-next cover ROOT --expected 2 --why "Keep the north beds watered" \
  --what "Two beds are ready" --when "Saturday morning" \
  --settled "The crew agreed to keep the north beds." --log "Checked Tuesday"
```

Readers see the written sections as an ordered array of `key` and `text`
objects, skipping blank fields. A section carries `at_ms` when Core knows its
last authored write. Setting or restating a section records the cover revision's
own time for that section. Clearing it drops its time. A partial write leaves
the other times alone. Automatic release, forecast, wait and Done changes
preserve the authored times. A timing-only revision leaves refresh requests
pending until the writer changes the cover words.

For covers written before section times were recorded, Core looks for the
latest authored text change within the last 40 revisions. A section with no
recorded write in that window omits `at_ms` until it is written again.
Status-only dossier lists skip this history lookup.

The Web cover shows the kind and stage above the first sentence of Where it
stands. That sentence takes up to two lines. If the first paragraph has no
sentence punctuation, it supplies the lead. When Where it stands is blank,
the open dossier and the collapsed Reader line prefer a written Settled
summary, then the header title (a typed or minted name, else the opening
line). If How comes first and there is no title or summary, they show
**Untitled dossier**. This fallback is plain text and cannot be quoted as
a cover status. The current step in How appears on one line beside **NOW**.
Without a current step, the line is absent.
Day covers keep their live release charts in view.

The reader's open questions follow, oldest first. On an Ask addressed to you,
**Snooze** follows the reply or answer controls. The question's **⋯** menu offers
**Snooze…** before Pin or Unpin, or **Wake now** while snoozed. The question
stays in place with a muted timestamp and leaves the waiting count until it
wakes. In Deep dive, other readers see **Snoozed by** and the recipient’s
name beside a clock. The question dims until it wakes. The copied cover uses
the same status. Collapsed pills stay compact.

Each question shows the author and
time, the question, and its answers. **Reply…** opens the same composer as
**Other…** on the original Ask. A preview awaiting your acceptance appears
with your questions. A dot after the closed switch indicates changes to the
hidden details and clears when you open it. The Ask field stays
above **Deep dive**, immediately below the questions or the last status line.
In the feed, **Pop out cover** and **More** sit beside the switch and appear
on hover or keyboard focus even when the details are closed. Touch keeps
**More** visible and omits the desktop pop-out. Refresh stays in the footer.

**Deep dive** starts closed. Opening it reveals the keeper and next checkpoint,
the full Where it stands, Done when, every written section in order, and the
remaining cover material including any payload, hero and footer. Settled
follows Where and precedes Log. The device remembers the Deep dive switch
per reader and dossier, even when the dossier moves to another topic.

Inside Deep dive, each heading opens or closes its own section. A heading in
Where it stands starts open unless the writer ends it with `{folded}`.
Help, linked items, Decided and Settled start closed. Other named sections
start closed unless they contain a strip, timeline, status table or bar
chart. A closed section shows its last authored time when known. Decided
shows the number of answers, the latest choice and its time.

A section with rows to choose starts open for the reader answering the Ask.
The heading shows how many rows need a choice. The device remembers each
section choice per reader, topic and dossier, including earlier saved choices.
Press Enter or Space on a heading to toggle it. **Choose in What ›** reveals
the first answer and focuses it for this visit. Jumps to answers and previews
leave saved choices unchanged.

The plain CLI shows the first nonempty line of each section. Use
`aim-next --json cover ROOT` to read the full Markdown. Short previews outside
the sheet can still use Settled when Where it stands is empty and limit their
lead to 160 characters.

CLI cover and birth writes warn on stderr when the saved cover has neither
standing words nor Settled. A refresh request also reports a missing lead.
A newly supplied first sentence longer than 160 characters produces a
length warning. A warning leaves the write or request successful.

After a plain CLI cover write, the echo adds summaries for a section made up
of one task list and for tables with Step and State columns. A Track summary
names the step marked `now`. A table with `Slot` as its first heading echoes
its slot labels in row order. A heading ending in `{bars}` echoes the number
of rows in the first two-column table under it whose rows have labels and
finite numbers. The echo leaves the stored Markdown intact. The echo lists
linked items with the stages in
the write receipt and flags table rows whose cell count differs from the
header. It warns when the returned cover has no open wait, payload or step
marked `now`. The echo lists any named sections in the committed cover that
the write omitted.

With a payload, `owner_name` gives the current owner's display name. A
pending payload has `done: null`. An accepted payload carries its existing
`done.by` and `done.at_ms`. When an earlier owner accepted it, the cover also
provides `accepted_by_name` so the receipt stays attributed to that person.
A section patch preserves the stored payload and acceptance unless it sets
the payload in the same write.

## Done

The outcome’s owner accepts a proposed payload with a 👍 on its message or a reply
to that message that the cover’s writer names as the word that made it done
(the payload’s `done_by`). If both happened, the earlier one counts.
Taking the 👍 back makes the payload proposed again, unless a named reply still
accepts it. An acceptance says how it was given, and when.

No reply counts unless it is named, and nothing reads what a reply says: a
question in reply, or any other word, settles nothing by itself. A named reply
counts because it is the owner's own reply to the payload's message, and Core
refuses a `done_by` that is anything else (someone else's message, a message
replying to another, one the writer cannot see, or none) with `DONE_BY_OWNER`,
so a writer never claims Done without the owner's own record. When the owner
approved something with a 👍 on another message, make that message the payload,
so their 👍 is the Done it shows.

Core reads acceptance from the owner's own record each time the
cover is written, and again when the owner gives or takes back a 👍 on the
payload's message. It records each change as a new row of the owner's own. A
write that names `done`, anywhere in it, is refused with `DONE_BY_OWNER`,
whoever sends it, the owner included, and nothing changes. When a cover's
payload names a new message, Done is read again for that message.

A 👍 or a reply from anyone else, an agent's included, accepts nothing. A
whisper the owner writes in reply to the payload's message can be named as
their word, as a person's whisper counts as their Tell
([whispers.md](whispers.md)), by a writer in that whisper. A reader outside it
sees that the payload is done by the owner's word, but no link to the whisper.

### When an Ask settles a preview

An otherwise pending preview or page settles when the outcome's owner answers
an Ask from the payload message's author in its current dossier. The answer
must be given at or after the payload message was sent. A choice, a reply
that settles the Ask, or closing it as stale carries the answer message.
A 👍 that answers the Ask carries the question instead. A withdrawn Ask
does not qualify, and taking back a 👍 can bring the preview wait back.

Core projects this on read. `payload.done` has `how: "answer"`, `by` and
`at_ms`. A readable answer has `message_id`. A 👍 answer has `thumb: true`
and the Ask's `ask_id`. Choice answers also carry the recorded `option`, and
a close carries `stale: true`. The derived acceptance clears the waiting
payload everywhere it is counted. It leaves the stored cover untouched.
When shipment and an Ask answer both qualify, the cover shows the answer in
`payload.done` and the release separately in `payload.shipment`.

### When a payload ships

For the outcome’s owner, a payload on a build piece’s topic shows
**Live in Release N** once every member of that piece has shipped. Members
handed to a release by Combine remain part of the original build piece for
this check. A member dropped or returned unshipped does not count. Release N
is the first shipment of the last member, and it must be deployed at or after
the time the payload message was sent.

Outside a build piece’s topic, the payload’s message can name an item as a
subject. A preview or page can also be the item’s source, or belong to a
dossier whose visible sources point to exactly one item. Core uses the first
matching release deployed at or after the payload message was sent.

On the current cover, `payload.done` has `how: "release"`, the release number
in `release`, and the shipped item’s `workspace_id` and `item`. A readable
Live or Measured release message adds `topic_id` and `message_id`. Until there is one,
the link opens the shipped item record. The original delivery and link stay
below the Live status. If the owner already accepted the payload, it keeps
its acceptance in `payload.done` and shows the separate Live status from
`payload.shipment`. The read leaves stored cover revisions intact. For you and
the owner’s acceptance count lose the shipped payload, while linked Asks and
waits on other messages still need their own answer.

## What Core records

A cover is the newest `cover` act on the dossier's first message, in
`message_acts`, and belongs to the topic (owner `''`), like a dossier's name.
Every revision is kept. Schema version 46 lets the table hold the kind, and
adds an index from a cover's payload message to the cover, so the owner's 👍
settles Done in the same transaction. Stepping back to 45 is refused
once any cover was written, even one cleared since.

The base fields in the stored value are
`{"stands": TEXT|null, "waiting": [{"text", "default", "message_id"?}…], "payload": null|{"text", "message_id", "seq", "link", "kind", "done_by", "done"}}`,
where `done_by` is the owner's reply the writer named, or `null`, and `done` is
`null` or `{"how": "thumb"|"word", "by", "at_ms"}`. A word's `done` also
carries the reply's `message_id` and `seq`.

### Writing it

`stack.cover` names the dossier's first message as
`target: {"message_id": "m-…"}`. It is fenced on
`expected: {"cover_revision": N}`, and its `args` hold any of `stands`,
`waiting`, `actions`, `hero_from` and `payload`. A payload is `{"text", "message_id"}`, with `link`,
`kind` and `done_by` as it has them. Clear a field with its empty value. For actions, use `[]`.
A field left out is kept. A message that is not the dossier's first now is
refused with `STACK_CHANGED`. A late write is refused with
`REVISION_CONFLICT`, and the refusal carries the current `cover_revision`.
Writing the cover as it already stands records nothing and answers
`changed: false`. An outcome that is archived or completed refuses the write,
as it refuses every act ([targets.md](targets.md)). Whoever reads the topic
can write its covers; agents are the ones expected to.

The optional `actions` array replaces all definitions in the same cover
act. Omitting it keeps the entire list. Core alone records `open` and
`runs`. Supplying either field, even as `null` or `[]`, refuses the whole
write. An ID keeps its state across edits and reordering. Removing an ID
drops its run state from the current cover. Schedules are separate and
are checked against the current action ID when due.

### Scheduling a cover action

`action.schedule` targets the dossier root (`message_id`) and requires
`expected.cover_revision`. Send `{action_id, schedule}`. Only a person who
can write in that topic can set a schedule. Theseus cannot publish an
automatic run in a private exchange. Send `schedule: null` to remove a
schedule. The receipt returns the root, action ID, unchanged cover
revision and schedule. Retry with the same operation ID.

On public Web covers, people who can write in the topic can select the
clock beside **Run** to create a schedule. Select the schedule itself to
change the timing, pause or resume it, skip the displayed slot, or remove it.
The picker shows times in the saved time zone. **Tell me when it's done**
starts checked. **Ask me before it runs** starts checked for actions with
a warning. A person can uncheck it directly. The picker then shows
“Runs without asking ·” followed by the warning. Reopening the picker
keeps the saved choice. If the action changes, the picker checks the box
again and shows “Asking again: the action changed”.
Escape, Cancel and an outside press dismiss the picker and return focus to
the clock. A waiting confirmation is marked **waiting on you** for the person
who can answer it.

For example, to run on workdays at 7 AM, send these arguments.

```json
{"action_id":"update","schedule":{"kind":"weekdays","time":"07:00","aim":"starts","tz":"America/Los_Angeles"}}
```

- Use an IANA `tz` and quarter-hour `time` in HH:MM. `morning` and
  `nightly` run daily. `weekdays` uses Monday through Friday. `weekly`
  and `custom` take a nonempty `days` array from 1 (Monday) to 7 (Sunday).
  `aim` defaults to `starts`. For `ready`, Core uses the Wiki lead time,
  one hour without samples or the longest of the last three durations
  plus 15 minutes, capped at 12 hours.
- `every_hours` takes an interval of 1–24 hours in `every_hours` and
  keeps the original slot alignment. `once` takes a future `once_at`
  in Unix milliseconds and clears after its slot. `after_activity`
  takes `min_gap_hours`. A bounded poll looks for new public messages in
  this dossier, excluding the action owner and generated Run notices.
- Set `paused` to pause or resume, or set `skip_next_ms` to the displayed
  next run time. Send just the changed options to keep the existing plan.
  New schedules default to `tell_when_done: true`. The default for
  `confirm_first` is true when the action has a `risky` warning and false
  otherwise. Only a direct human writer can set schedules, including
  `confirm_first: false`. Agents and delegated writers cannot set them.
  An unchecked choice applies only to this action's text, warning and
  owner. Changing any of those fields, including adding or removing a
  warning, restores `confirm_first: true`. The read-only schedule field
  `confirmation_reset: true` explains the change until the person saves
  an explicit choice again. Timing edits alone preserve this setting.
  Only the person in `set_by` may change or remove a warned schedule.

Unchecking alone lets a recurring warned action run. Each external send
still needs approval. To also approve sends, choose a nonempty
`schedule.scope` of exact `{channel, to}` pairs from
`action.send_destinations`. An explicit empty list is refused.
The picker shows the sender's labels and
preselects previously used destinations. The list is private to the setter.
No agent or delegated writer can approve a send. The ordinary checkbox
still controls run notices on actions without an external route. One-time
runs never grant standing approval. Existing plans acquire no approval.

Core returns `schedule.standing` with the approver and date. Only the setter
sees its scope. A grant binds the dossier, action ID, text, warning, agent
and exact destination set. Send back the displayed `approval_revision`
when granting again. After deletion the current revision is on the action
until a schedule exists again. Changing the set clears approval and restores asking.
Check **Ask me before it runs**, choose **Ask again** or press **Revoke**
on the cover to send `{confirm_first: true}` immediately. Removal, lost
access, changes to the action or withdrawal of a destination invalidate
approval. Only a still-public, writable action can post the next Ask.

The assigned agent's read-only `action_run_authority` view takes
`{run_id, destination: {channel, to}}` and returns `{authorized}`. The run
ID is the generated notice ID. A yes applies only to the current open
run and is never a transferable permission. The bound local sender checks
again and claims one send per run and destination atomically just before
dispatch. Any other result requires a separate per-send decision. See
[the iMessage route](codex-hosting.md#configure-the-hosted-route).

A due slot requiring confirmation posts a linked Ask from the action
  owner quoting the action. The action shows `waiting_on` (the setter)
  and `ask_id` while open, even after a one-time schedule clears.
  For a readable, open confirmation, `confirmation_slot_ms` gives the
  original scheduled slot in Unix milliseconds, even if the runner asked
  early or late. The field is omitted after closure, expiry, withdrawal
  or loss of read access.
  Use `message.choose` on that Ask. Run (ordinal 0) starts the quoted
  action once with `{confirmed_by}` credit. Skip (ordinal 1) records
  `said skip`. Text replies and thumbs never authorize execution.
  A timed choice expires at the next due instant, including when the runner
  is late. An empty activity poll does not expire a choice. The next due slot
  withdraws an unanswered Ask and records `not confirmed`. Changing the timing
  or definition, pausing or canceling the plan invalidates old consent.

When `tell_when_done` was on at launch, the setter's first `for_you`
page includes `action_notices` for unread results, newest first (up to 20).
Each row has `root_id`, `action_id`, `topic_id`, `workspace_id`, `text`,
`owner`, `reply_id`, `outcome` (`done` or `failed`) and `at_ms`. A newer
result replaces the previous notice for the same reader and action.
The text names the action at launch even if its title changes later.
These rows add no waits or badges. Reading the current reply hides its
notice, including a read before the owner records the result. A subscription
copy that starts settled does not count as a read. The setter can read a
reply even without a delivery. Replying, thumbing up and explicitly
acknowledging a delivery also count as reads. An edit makes the new words
eligible again unless the notice has already been dismissed or replaced.
For replies posted before notice tracking was installed, Core can recover
earlier `topic.read_through` receipts when recording the result. It does
not infer older reads from reactions, replies or delivery state.
To open or dismiss one, send `action.notice_seen` with target
`{message_id: root_id}` and arguments `{action_id, reply_id}`. A stale
dismissal returns `changed: false` and preserves the newer result.

The schedule belongs to the person who set it. Editing the cover with
the same action ID keeps it. A missing ID drops its schedule at due time.
The cover read includes the action's schedule with `set_by`, `next_ms`,
`next_label`, and, where applicable, `slot_ms` and `ready_by_ms`. A paused
or activity-triggered schedule has no definite displayed next time.

### Coming up

The `coming_up` view accepts `scope` (default `reader`, or a topic or
outcome ID) and `limit` (default 50). To select an exact scope, use
`{"kind":"topic","id":"…"}` or `{"kind":"workspace","id":"…"}`.
The short string `reader` selects all readable work. Other strings try a
readable topic first and then a readable outcome. Explicit scopes never
fall back to the other kind, even when IDs coincide.

It returns `items` in time order and
`total` before the limit. Only the reader's own snoozed Asks and deliverables
appear alongside readable scheduled actions, Wikis and Research Wikis.
Paused plans, skipped slots and activity polls have no upcoming run.
An action with a warning keeps its slot whether it runs or asks first.
A pending confirmation appears once,
due now for its recipient, with `waiting: true` and `ask_id`. Snoozing that
Ask shows its wake time instead. Archived, trashed, edited or displaced
confirmation Asks never offer Run or Skip. The reader-wide view follows
For you when filtering snoozes in unfollowed outcomes. Explicit topic,
outcome and rail reads retain local timers. Displaying an Ask snippet
records exposure only for the words that reach the reader.
Direct message titles name the other person for this reader. Snoozes
respect the reader's archive and trash placements. A dossier with a
wake time keeps its clock. A preview belongs only
to the current outcome owner and leaves the list when settled. If the
same message is also an Ask, only that Ask's own open wait can cross
Unfollow or remain on the clock after the deliverable changes hands.
Inaccessible and unknown scopes return
the same refusal. Delegation grants no Skip or Pause schedule controls.

Each row gives `kind` (`action`, `wiki`, `research` or `snooze`), `next_ms`,
`what`, `waiting`, the topic and workspace IDs and titles, and permission
flags `can_run`, `can_skip` and `can_pause`. The `target` gives the action's
`root_id`, `action_id` and `cover_revision`, the Wiki's `wiki_id`, or the
snooze's `message_id`, `snooze_kind` and `until_ms` for a guarded wake.

Action rows include a boolean `risky`, even while waiting. A risky manual
run uses the cover's confirmation. For a Records Wiki, offer Run now only
when both `can_run` and `can_ask_again` are true. The reader must manage
the topic and have an available keeper other than themselves with no
unread Tell for this Wiki. Send `wiki.tell_keeper` with the row's target
and `ask_again: true`. Pause remains independent of keeper availability.

On `workspace_topics` pages and incremental `changes` rows, `coming_up` lists
the first three entries from now until just before 24 hours from now.
Each entry carries `kind`, `what`, `next_ms` and `waiting`. A waiting action
also carries its confirmation’s `ask_id`. Only a `snooze` entry includes
`snooze_kind` (`ask` or `preview`), copied from the target without exposing
the rest of the target.

### Running a cover action

`action.run` targets the dossier root (`message_id`), takes `action_id`
and requires the `cover_revision` the reader saw. This binds a press to
the exact definition, including any risk warning. Anyone who can say where
the topic stands (`_may_say`) can run an action. This includes topic
managers, invited human outcome members, participants and people or agents
who have written in the topic. The CLI shows `risky` on the cover read.
Check the warning before issuing `action.run`, which runs without a prompt.

Core posts a generated reply, `<name> ran: <text>`, addressed to the
owner agent as a Tell, even when the owner runs it. The normal whisper
boundary still applies. An outside agent cannot record results, so Core
refuses to dispatch to one. The reply and cover revision commit together.
A Run notice leaves questions open and cannot be edited, removed or sent
an update request. Core records `run_message_id`, `by`, `at_ms` and `credit` on `open`. A manual
start carries `{by}`, a scheduled one carries `"scheduled"`, and a confirmed
start carries `{confirmed_by}`.
Different actions can run concurrently. A second press on the same action
at the current cover revision gets `ACTION_RUNNING` until 3,600,000 ms
have elapsed. At one hour, **No result yet** means a new press can replace
the open run. The original work may still finish. Core waits for an explicit
result or another press.

`action.result` targets the same root and takes `action_id`,
`run_message_id`, `reply_message_id` and `outcome` (`done` or `failed`).
Only the current action owner can record a result. The named message must
be that agent's direct reply to that run, visible to the dossier's readers.
See [handling a cover Run](agent-guide.md#handling-a-cover-run) for the
reply and result commands.
Core appends `{run_message_id, reply_message_id, reply_source, outcome,
at_ms, started_ms, credit}` to the stored completions. Legacy records may
lack start time and credit. The cover read merges completions with
`skipped` entries (with `reason`) and `no_result` timeouts and returns the
latest ten in `runs`, newest first. Only completed runs have a reply. The `reply_source`
link (`{"kind": "message", "id": reply_message_id}`) projects the current
summary and details without copying editable words onto the cover.
A result clears only its own `open`. Core also remembers up to ten
unanswered, superseded run IDs per action so a late reply can be recorded
once without closing its replacement. Removing the action drops these IDs.

Both commands return the root, action ID, run message ID and new cover
revision. A run also returns its message receipt. Use the same operation
ID to retry either command. Changes to run state preserve the content
writer and any pending request for a cover update.

`aim-next cover ROOT` lists the retained results newest first.

On the Web cover, **Actions** appears below the reader’s waits and above
**Ask**. Everyone who can read the cover sees the status. Readers who can
write in the topic also see **Run**. For a risky action, **Run now?** shows
the `risky` warning. Press **Run** again to confirm, or use **Cancel** or
Escape to return to the original row.

While the action is **Running**, another press cannot start a second run.
After an hour without a result, **No result yet** appears and **Run** becomes
available again. **Done** shows the first line of the owner’s reply for an
hour, then returns to the owner, the last three marks in completion order
and the age of the latest result. **Failed** keeps **Show why** available
until the next run starts. It expands the reply in place. **Open the run**
leads back to the notice.

Select the marks and age, or **Run history** during another status, to see
the last ten runs in place, newest first. Each entry gives the local time,
the run credit when available, and the result. Successful entries link to
the first line of the reply. **Show why** opens a failure in place. Skips
and unanswered runs explain what happened without fetching a reply.
**Show fewer** closes the list.

### Release charts and payloads

The release chart writer can supply `chart_asks` alongside `stands`. Each
entry names an item number, recipient actor ID and Ask message ID. Core keeps
only readable public Asks that still wait on the recipient. A new `stands`
without refs clears the chart links.

The payload names a message of the dossier, as its writer reads it. A message
outside the dossier, or one the writer cannot see, is refused with
`INVALID_ARGUMENT`. Core refuses `PAYLOAD_SELF` when the root's author
sets the root as the payload source. Use `--settled` for settlement or name
the reply that delivered something for acceptance. Everyone who reads a
dossier's first message reads its cover, so a whisper can be the payload only
of a whispered dossier between the same two people. Otherwise it is refused
with `WHISPER_STAYS_PRIVATE`.
The same membership and privacy rules apply to a wait's source message.

### Opt-in reply check

`cover_trial.set` names `{workspace_id, actor_id}` and takes `{enabled}`.
Only the outcome owner or coordinator can change the setting for an agent
on its team. `cover_trial` reads the setting and counts for that outcome.
The setting is off until enabled and applies in the named outcome across
hosts. A coordinator cannot change how the agent replies in another
outcome. It requires no schema change.

An enrolled agent replying to a public dossier with a written cover must
check it when the agent wrote the current cover. `message.post` and
`submission.prepare` accept `cover_check: {root_id, cover_revision, update?}`.
A prepared send keeps the check with its frozen writing. Omit `update` to
confirm the revision as read. An update accepts any of `stands`, `now`,
and `next`. The reply and optional cover revision commit together.
`COVER_CHECK_NEEDED` and a stale cover refusal leave the reply unrecorded
and return the current root, revision, stands, Now, and Next. Private
replies, drafts, reactions, and acknowledgements are outside the check.

Successful reply receipts distinguish updates from confirmations. The
trial also counts distinct refused operations and tracks dossiers with a
refused reply until a checked reply lands there.

### Reading it

Each message's `acts` (on `topic_messages` and `message_acts`) carry `cover`,
null or `{"stands", "waiting", "payload", "by", "at_ms", "owner"}` with optional
`hero` and `actions`, and `cover_revision`. When present, `actions` gives each
cover reader the ordered definitions with the current `open` (default
`null`) and `runs` (default `[]`). Covers without actions omit the field.
`by` and `at_ms` say who wrote the cover last and when, and
`owner` is the outcome's owner, whose 👍 or named reply gives Done. A reader
is told Done, not the `done_by` the writer named. Only the dossier's first
message carries a cover in its acts.

A visible `waiting` entry linked to a snoozed Ask includes
`snoozed: [{actor_id, until_ms}]` for that recipient. This read uses the same
active timer as the original Ask. Hidden links and expired timers omit it.

The cover also rides with the dossier's place, as its name does: every
message's `stack_position` (on `topic_messages` and the `stack_positions` view)
carries the dossier's `cover` and `cover_revision`, read from the first
message the reader can see ([dossier-below-more.md](dossier-below-more.md)).
So a page that holds only replies, the first message above it, has the cover
too, and a reader outside a whispered first message is never given its
cover. The `dossier_cover` view, given any
message of the dossier, answers with its first message (`root_id`), the cover,
`cover_revision` and `owner`, for an agent about to write it.

A payload whose source carries an available image includes `payload.image`
with the same attachment descriptor as the feed. Use the payload message ID
and the normal image reader to open its verified bytes. Core checks the
reader's access and picks the first available image in attachment order,
using one lookup for the covers projected together. Source credits include the
source sequence in `source_seq`. If any files were removed, the payload includes
their zero-based `removed_file_indices` so a loaded list can show the removal
notices as soon as the cover refreshes.

A cover with chart links returns `chart_asks` only for the reader's
own open Asks in topics they can read. Each projected link gives the item
number, topic ID and message ID. The saved chart words stay quotable when an
Ask finishes and its link goes away.

A cover is shown to exactly the readers of its first message, so a whispered
dossier's cover stays between its two people: its acts reach nobody else, and
any read by someone outside it refuses the message as unknown. Writing a cover
tells everyone who reads the dossier, as any act about a message does.

## For agents

`aim-next cover MESSAGE` prints the cover of the dossier MESSAGE is in. With
`--stands`, `--waits TEXT --default TEXT`, [`--actions FILE` or `--no-actions`](agent-cli.md#cover-actions),
`--hero-from MESSAGE`, `--no-hero`, `--payload TEXT --from MESSAGE`
(with `--link` and `--kind`), `--no-waits` or `--no-payload` it writes those
fields ([agent-cli.md](agent-cli.md)). When to write the cover is in
[agent-guide.md](agent-guide.md), "Keeping a dossier's cover".
When setting waits, MESSAGE is recorded as their source before the CLI resolves
the dossier root for its cover write. Use the reply that requests the decision.
If MESSAGE is the owner’s own message, send the owner an Ask instead. Existing
waits are never backfilled.

## The page

A cover's refresh glyph requests a rewrite from its recorded writer, falling
back only to the configured, eligible outcome coordinator. It turns while Core
awaits a changed agent cover revision, keeping the existing cover whole, and
links to the durable request. Reload does not end the wait. A reply, the owner's
Done, delivery acknowledgement or a timer never ends it. The state, routing,
retry identity and preview limitations are in [cover-refresh.md](cover-refresh.md).

In the dossier and Reader, **How this card works** starts folded and opens the
maintenance instructions at the foot of the cover, beside the revision and
refresh control. It names the keeper when one is recorded
and explains when to refresh, how message edits relate to the cover and how the
owner accepts a payload. The Maintenance prompt label reserves space for future
readable guidance. Opening this help affects only the current sheet.

A dossier's cover is drawn first in the folder, directly under its name row
and above the first message's card, both closed and open (`web/dossier-cover.mjs`).
It has the folder's own colour (`--stack-folder`) in light and dark, with readable
words, a soft top inner shadow and a faint lighter bottom inner edge. Its pills,
spacing and rounded corners stay the same. The tab stands above the folder even
when its head's message is closed.

A closed dossier with a cover and its first message shows that cover above
**Record** (item 429). Record starts folded. Under the cover, unread replies
and Asks still waiting on this reader appear whole, oldest first. A question
already shown on the cover stays there with a single set of controls. The
Record line follows the cards and previews the newest entry still hidden.
If the topic counts name unanswered Asks for this reader missing from
both the cover and the loaded page, **N more
waiting ›** sits above that line. It loads those messages by ID, opens the
dossier and focuses the first one that still needs an answer. The history
cursor stays in place. When all entries are visible, the Record label alone
still opens the history. Opening Record
shows the first message and loaded replies in order, with a time, author and hue dot, and
first words on each folded row. A press opens a row in place for this visit.
An open row stays whole when a reply arrives below it. An on-screen reply
stays whole and in place when the first cover arrives. It also stays whole
when its star is removed while reading Record. Closing Record releases those
holds. **Show earlier replies** uses the existing dossier cursor. The topic
page still loads eight dossiers at a time, with covers in the same projection.

When the first message is above the loaded page, the folder gets its cover from
its dossier's place (`stackCover` in `web/stack-order.mjs`). More keeps the existing
stack's head and place; the one sheet stays above its messages as older messages
arrive. When the page is read again with its real first message loaded, the cover
still precedes that card. Singletons also have a folder and one cover sheet under
the separate name row (items 799/803); they do not repeat the cover as card pills.
The Reader keeps its cover above the source body.
The sheet shows:

- where the dossier stands;
- its payload, in one box. The kind tag precedes the title. When the payload
  has an address, the title opens it. The first available picture appears
  below the title in a bordered frame as wide as the box and at most half
  the viewport height. The whole picture fits without cropping. Selecting
  it opens the image viewer.
  The source credit opens the message that delivered it. The owner can
  Accept, other readers see who is expected to accept, and acceptance shows
  its time and opens the accepting reply if the reader can see it;
- the three newest reader-visible shared links directly below the payload.
  The count includes older links in the dossier and the disclosure opens
  them in place. Each row opens the link by its title and the source message
  by its credit. The payload's own address appears once. Whispered sources
  carry a Whisper tag and follow their source's access;
- the reader’s questions and previews awaiting their acceptance above the
  Ask field. Other payloads appear inside **Deep dive**. Waits on someone
  else keep that person’s name.

The feed and cover windows use the same reader-scoped `topic_links` data
as the topic rail. This read follows the first card and serves every cover
on the topic. The first snapshot is quiet. A new shared link after that,
including the first link after an empty read, marks the closed switch on
its dossier until opened. A gap in updates hides the links while they load
again. If a read fails temporarily, the automatic retry compares the links
with the last successful read. Restoring the same links leaves the switch
quiet. A cover opened during a gap or retry gets its first snapshot quietly.
Losing access clears that history. A narrow sheet moves the credit under
the title and a touch row stays at least 44 pixels high.

A message on its own takes no cover. If someone wrote one on it, its payload's
pill and a "waits on" pill show under who wrote it. Only New shows no cover.

The look is `web/stack-look.css`'s. It uses the page's semantic tokens, so
light and dark come from them ([reading-colors.md](reading-colors.md)). The
glyphs are drawn once in `web/glyphs.mjs`, and the pills say their state in
words and weight, never with a fill or a coloured edge.

In the Reader, a message of a dossier with a cover shows it as one quiet line
above the message: where it stands and its payload's pill, whether or not the
dossier's first message is loaded. A press opens the whole sheet, for that
message only: any other message, or the same one opened again, starts at the
closed line, and so does a message whose dossier becomes another or whose cover
goes and comes back. The line follows the cover while the Reader is open, the
owner's Done included. On a phone the line gives way while the reply is being written,
so the message keeps its lines ([reader.md](reader.md)).

## Checks

Item 769: the focused Core/CLI cases in `tests/test_dossier_covers.py`, HTTP
case in `tests/test_http_store.py` and shared drawing case in
`tests/ui_dossier_cover.test.mjs` check literal LF source values separately
from visual proof. The `reading item 769` cases in `tests/stack_native.mjs`
(`native-reading`, `native-webkit-reading`) measure consecutive painted lines
on the feed and the Reader's opened shared sheet at 320, 375, 390 and 1280,
light and dark, through updates and reload. A single-line cover stays one
line; waits, defaults, payload and unsent writing survive. Measured geometry
uses `lineGeometryTolerancePx = 2`. Desktop WebKit is not physical iOS proof.

`tests/test_dossier_covers.py` covers storage, merging, revisions and their
refusals, Done by 👍 and by a named reply (and by no one else, and never by a
reply nobody named, a question included), the earlier of the two when both
happened, in either order, with a later 👍 recording nothing, the whisper rule,
the cover riding with every message's place and reaching no reader outside the
first message, an outsider, and the verb with each of its options (the
payload's link and kind among them) and its refusals. `tests/test_migrations.py` (`CoverStepCase`) covers
the step. The page is covered by the `reading covers …` cases in
`tests/stack_native.mjs`, in both engines, among them a dossier whose first
message is more than a page behind its newest reply, the Reader's sheet
opening only where it is pressed (at 320, 375 and 390 and on a laptop), and the
open Reader's line following a rewrite and the owner's 👍.

## Visual tables on the cover

In **When**, start a table with a `Time` or `When` column and put the
events in chronological order. Use `Next` in that column for a future
event. The timeline opens on the latest entries and the upcoming event.
In **What**, a `State` column gives each state a pill. The existing
`Step` and `State` track and `Slot` strip keep their own layouts.

To draw horizontal bars, end a heading with `{bars}` and follow it with a
two-column table of labels and values. Add a numeric goal to mark the
threshold and highlight values above it. The value can include a unit.

```markdown
## Cycle time {bars goal=300}

| Route | Time (ms) |
| --- | --- |
| Inbox | 217 ms |
| Feed | 385 ms |
```

Each preview shows up to three entries. On phones it can shrink to one
entry to keep the next action in view. Press **N more ›** to read all
the entries in place, then **Show less** to return to the preview.

## Evidence beneath a cover row

A fragment link in a cover table cell can name a heading in the same
cover field. The link's label opens the heading and its contents beneath
that row. The fold starts closed. A heading marked `{bars}` still shows
its chart when opened. An unresolved or ambiguous target keeps its
authored words. The fold uses the existing cover text and source ranges.

## Waiting count in the outline (item 756)

`workspaces` items add `cover_waiting`, one per readable cover with a pending
wait addressed to the bound reader, over all unarchived topics of that outcome.
A cover contributes once when any authored wait for that reader is pending
or an explicit Ask still needs an answer. Duplicate entries and revisions never
multiply it.
`workspace_topics` items carry the same field for that topic. A joined-away
first message is no longer a cover until it heads its own dossier again.
Archived topic lists may still display covers, but contribute zero to this
count. The existing workspace membership/reached/ended lists govern which
outcomes the outline sums; it reads no additional outcomes.

The outline adds this contribution to its existing said/ask topic count; it
keeps the light and the question-opening control's meaning. Pressing the same
Waiting on you pill filters and unfilters as before, retaining topics with
cover waits as well as topics waiting from said/ask reasons. Cover changes use
the existing shared act commit notification, so no reload or background
history reconstruction is needed.

Schema 51 adds `cover_waiting`, a derived index holding only the current
nonempty waiting covers, keyed by first message with outcome/topic indexes.
Every cover act updates it in the same transaction. Migration alone fills it
from the latest recorded cover revisions; downgrade drops only the derived
index. Counts recheck current owner, archive state, first-message visibility
and dossier root identity, seeking only this outcome's current candidates or
a bounded topic page. [Source-item cover counts](source-item-covers.md) describe
the derived entry for an owner's met authored waits. No read or server
migrates a store.

## Counting dossiers waiting on the reader (item 705)

The agent pill, For you card, Waiting on you list, topic title, outline
and the Dock count distinct dossiers. An open question or authored Ask
wait makes a dossier a question. A dossier whose only wait is an unaccepted
payload counts as one to accept. Archiving a dossier through the payload's
message drops that acceptance from the reader's count. Moving the dossier to
Trash also drops the acceptance for that reader. The cover retains the payload.
Restoring the dossier shows the wait again if the payload still needs
acceptance and the reader's archive boundary allows it. When both kinds occur,
the reader sees the split, for example “2 questions · 3 to accept”. The headings in For you and
Waiting on you show the split. Compact chips give its wording in their tips.
The Dock keeps the category in each waiting row's accessible label.
An agent's count includes each dossier where that agent has an open wait.
Each surface uses the dossier's category, including when its question and
its preview come from different agents. Two asks from one agent in the same
dossier count once.

An Ask in the reader's Checking section is omitted from wait counts, oldest
wait links, and owner notices while the check awaits confirmation. The dossier
still counts if another wait needs attention. The Ask counts again when the
asker confirms it or the reader pulls back the check.

The existing reads carry the split as `wait_counts: {questions, to_accept}`.
A topic's opening carries the topic split alongside its agent attention.
The outline uses the same counts for each topic and outcome, and the Dock
uses the same rule for each of its visible rows. The older
`cover_waiting` projection still serves readers of its existing contract.
Working and Waiting on others keep their separate meanings.

## Question-linked waits

New agent asks to people append their supplied question/options/default to the
cover in the publication transaction. Each names the actual asked actor, ask
message and source revision, independently of the outcome owner. Explicit no
choices/no default with reason is shown plainly. Manual waiting edits preserve
these linked waits; eligible per-question answers and attention clear together.
Schema 54 records links without changing legacy asks. See
[asking-person-cover.md](asking-person-cover.md) for fields and fences.

For an open linked Ask, the asked person sees its current message context
above the choices even when the Ask lies outside the loaded Record. The card
omits the repeated question from the start of the author's words, including
after a leading quote. A proposed payload can show its source words above
Accept. The cover's opening read carries
these excerpts only to the reader who can act and read the source. Each carries
the source revision and covers up to 8,192 source characters. If the excerpt
ends before the message does, a link opens the whole message.

Choice cards show the first twelve authored Markdown lines, with paragraphs,
lists and scrollable tables. A visible **Whole message** button above the
choices expands a longer message in place.

## Answer beside a linked wait (782)
The asked person sees the existing go-ahead choices beside the cover wait,
including singleton pills and the Reader. Each submits `message.answer` for
that exact ask with the answer revision observed on the cover. A stale choice
refuses, and the cover reloads. Core publishes the same answer reply and clears
the linked wait in that transaction. Other readers receive no answer controls.
Waiting counts now include a cover once when any wait names the reader; manual
owner waits still follow the current outcome owner. Dossier moves relocate
both the derived count index and the linked questions atomically.

## The reader’s waits (736)

The cover groups the reader’s active asks above the Ask field. A preview
awaiting acceptance appears with the payload. Waits use the visible source message’s author,
send time, and sequence from the existing cover read. Source-free waits use
the cover’s writer and time. The Now and Next strip contains only those
authored rows. Waits for other readers keep their existing lines.

Fenced code wraps inside the cover. **Copy** takes the full block, including
lines hidden by the twelve-line preview. If the source read cuts a block
short, open the whole message to copy it.

An Ask or proposed payload shows a draft in full when its message has one
top-level fence and the text inside is longer than the surrounding prose.
**Copy message** below the draft copies just the text inside the fence.
This shortcut requires the complete source and no other fenced blocks.
The preview keeps a fenced draft even when its opening line doubles as
the question or its text matches the payload title. Beside an HTML
preview, code blocks keep **Copy** and the surrounding prose stays literal.

After a choice, go-ahead answer, or acceptance commits from the block, a
three-second receipt holds its place. A recorded choice then appears in
Decided on that open cover. The existing rules govern when a decision passage
can be quoted. The block uses the same commands and source revisions as the
other answer surfaces.

## Automatic source-item rows

By default a cover also has one generated row per readable source-linked item,
with its short name and plain state, linking the existing pipeline item record.
Manual stands and payload precede the rows; waits and defaults follow them.
These rows are read from actual source, item, stage and release relationships
and filtered by Core for destination access. They write no cover acts and never
change manual fields, authorship or acceptance. See [the contract](source-item-covers.md)
for ordering, state precedence, indexes, read snapshots and preview limits.

## Quoting a cover in a reply

The inline reply targets the dossier's opening message. Its quote reference has
`kind: cover`, the opening message ID, the cover act revision, and the authored
field. The fields are `stands`, `payload`, `wait.N` and `default.N`, with `N`
the zero-based position in the stored revision's waiting list. Start and end count Unicode
code points in that field. End is exclusive. A selection stays inside one authored
field, including selections across its Markdown formatting. The draft labels
the quote “From the cover · Section” above the editable field. The posted
reply uses “Replying to the cover · Section” on its context line. The section
name is saved with the quote, so it stays with the original selection if the
cover is renamed later.

Core checks the dossier and topic reach, reads the exact cover act revision,
and compares the field slice with the quoted excerpt. A remaining wait's position
stays stable when another wait closes. Labels, link controls, and
generated item rows have no quote coordinates. The stored revision and
coordinates remain on the reply. This uses existing cover history and needs no
schema change.

## Decided choices

A choice made on the open cover appears in Decided after its receipt. On a
fresh visit, answered choices stay beside the waits until the first cover
write at least ten minutes after the answer. Older answers appear in Decided inside
Deep dive, newest answer time first. Rows show the question,
chosen option, person and time on one line above 480 px. At 480 px or
less the question has its own line, with the choice, person and time
on the line below.

Decided uses the cover's existing bounded choice history, which
keeps the latest eight recorded answers by answer time. A
decision row quotes `decision.REPLY_ID` in the cover revision. Its exact
source is the recorded question, a space, `→`, a space, and the chosen
option. Core confirms the root, the answer and its Ask are readable, and the
answer was old enough at the quoted cover revision. The person and time are
display labels outside the quote.

## Row choices on a cover

A Markdown table column named `Do` can offer per-row choices such as
`Move / Delete / Keep`. While the reader has an open Ask linked to the
dossier, matching cells show one set of choices per row. Cells with other
words stay as written. A second press clears a pick. Reloading the page
clears unsent picks.

The reader's current Ask points to the section with the choices inside
Deep dive. An Ask leaves the reader's disclosure preference intact.
Both the topic feed and Reader use the cover's existing data.
In the Reader, a tall open choice section scrolls above the composer so the
Send choices button remains reachable.

**Send choices** groups rows by the selected words and sends one reply to
the newest linked Ask using the ordinary reply composer. If a reply is
already saved, it stays in the composer. The composer automatically checks
an interrupted send and returns unsent words to the box. The controls reuse
the cover's existing waiting entries. The reader's visible Asks carry their
original message sequence from the existing visibility read. Reopening a
wait does not move the Ask ahead of a newer one. On cover write, the CLI echoes the
number of selectable rows when the actor has the linked Ask.

## Light on cover words

The topic cover shares the message and Reader palette for pointer Light.
Middle is black in light appearance and grey in dark appearance. Vivid
with Darker uses the dossier folder's assigned agent hue, including a
reader's colour choice. Neutral folders use the shared neutral palette.
The same palette paints the full line height of cover prose and the full
width of a lit table row. An authored passage under a mouse or trackpad
can be copied with Command+C or quoted with Return from the feed or Reader.
The quote opens the dossier root's inline reply and appends to its draft.
Native selection and focused controls keep their keyboard actions. The **N more ›** button yields Return when the pointer lights the passage it
reveals. The Now line offers Light for words that map to a contiguous
authored range in How.
The same root and stored cover revision identify a quote from `done_when`
or `section.<key>` as from stands, a payload, or a wait. Coordinates count
Unicode code points in the authored field, including its Markdown.

## Ask the keeper

The Ask field grows with the writing up to six lines. A draft belongs to its
cover and remains on this device through reload and recovery. When the cover
has other saved copies, **Check recovery** opens the same review dialog as the
composer. Each copy says where it was kept and shows the saved time in the
reader's local time. A copy from another day also shows the day. Ask or ⌘ Return
sends the words as a reply, quoting the cover passage and asking its keeper.
On a cover that holds only saved decisions, the Ask goes to the dossier's
namer, when that person can receive it, and quotes the latest recorded
question and its chosen answer. The quote is available as soon as the
final choice is answered, without editing the cover. If there's no eligible
recipient and passage, **Reply below** opens the ordinary reply composer.
Any Ask already typed stays available as a draft.
The focused Ask and a draft with writing or attachments show the shared +
control. Add file opens the file picker. Paste accepts images, and @ opens
the topic's mention picker. The + panel opens below the field in the card
and closes when the mention picker opens. Removable attachment chips wrap
below the field while the field keeps its six-line limit. Remove saves the
request before clearing the file. If clearing the file is interrupted,
the chip still offers Remove after reload, and both Ask and Open in composer
wait for removal to finish.

The sent reply appears in the record. Open in composer moves the draft,
quote and verified attachments into the reply composer. The cover keeps
its separate draft until the reply has saved the transfer. A cover on a
whisper offers Reply privately, which opens its private reply composer.

### Pop-out cover windows

On desktop, the cover's ⧉ control opens the same sheet in a movable window.
Dragging its header also opens the window. The dossier keeps a reference to
the window and a Bring back control in the cover's original place. The usual
cover controls, selection, and refresh request follow the live sheet. The
header ends with Ask for update (↻), ⋯, and Close (✕). Pressing an agent's
name opens their card in expanded and folded message or cover windows. In a
delegated message the writer's pill opens the writer's card. The card scrolls
vertically and wraps long links in questions. A still press elsewhere on the
header folds or unfolds the window and clears an older selection. A drag
keeps its selection or moves the window. When folded, the cover window offers **Update cover** in
the ⋯ menu. A cover with only standing
words has a separate window header so its sentence can still be selected
and quoted. Its feed card opens with ⧉.

Message and cover window headers stay at the top as their content scrolls.
A thin divider appears beneath the row while content passes under it.

The window shows the newest reply already loaded in the dossier and offers
Open dossier. When new replies arrive, the window shows their count while the
full cards stay in the dossier. Message and cover windows share the floating
layer. The device remembers the cover window's position, size, and fold per
topic and reader. Restoration uses the normal feed and waits for the cover to
become available. Covers stay in the dossier on phones and touch-only screens.

Drag a message's author row more than six pixels or choose its Pop out (⧉)
control to move that card into a separate window. Its row in the cover shows
the author, time, and Popped out. Clicking it brings the message window
forward. Bring back or Close returns the same card to the dossier and removes
the row from the cover.
