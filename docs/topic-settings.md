# Topic settings: fields set in place

Topic settings opens from the topic header’s ⋯ menu or the topic’s menu in the
rail. It has no form and no Save. Closing returns focus to the menu’s control
when it is still visible, or to the topic header’s ⋯ menu.
A topic Ready for review also offers ✅ Done at its top, outside Topic
settings (below).
Four chips say where the topic stands, and Waiting adds a chip for each of
its people. The note, the reader's own part ("Your part") and, for topic
managers, the title are one line each. A tap
saves at once; a line saves on Return or when the person leaves it, by Tab,
by a press elsewhere, by ✕ or by closing Topic settings. Escape saves the
line too and keeps that press inside it; a second Escape closes settings.

## Rename at the title (item 656)

A pencil beside a topic's title, named and titled “Rename topic”, replaces
that title with its selected, one-line title field. It stays in the header:
Return, Escape or leaving saves, and an unchanged or emptied title
line sends nothing. The saved title appears in the header and the outline,
also after reload. The pencil is a quiet 44px target in both themes.

The pencil and Rename in Topic settings follow `reader_manages` on the topic.
The topic creator, the outcome owner and coordinator, and every human member
of the outcome manage the topic. Membership alone gives agents no management
rights. Topic management lets a reader rename, archive, remove participants
and manage the topic’s Wikis. Only the outcome owner and coordinator can
change the outcome team, title or purpose. Only the owner can transfer it.
Readers without this permission see no pencil. A Conversation never shows
one. Permission changes update the controls without a reload.

Both entry points use the very same title field and `topic.update`, fenced
only on the title. While saving it keeps the line; an error or a conflict
keeps the typed words and notice together in the header, with Return to
retry; Escape follows the same save path and retains a refusal. Opening Topic settings brings its field back
there, keeping its words and any save in flight. Nothing else is renamed.

If the reader loses topic management permission while editing, the header
shows the saved heading and hides the pencil, even if Core revokes `reader_may_say`
and the settings panel must rebuild. Before replacing that panel it reclaims
the lent field. The same field retains exact unsaved words, fences and any
operation already sent, disabled and hidden in settings while permission is
absent. An answer still settles that operation. Regaining permission can
resume those words; Return or Escape saves through the same owner. No
new title or archive command starts without the current permission.

## ✅ Done at the top of a topic

A topic Ready for review shows ✅ Done right after its state at the top of the
topic, before the note, whoever set it there: a shipped piece's topic waits
there for the person to mark it Done ([pipeline.md](pipeline.md)). It shows
only to a reader Core lets say where the topic stands (topic managers,
participants and anyone who has written in it, as
`reader_may_say` says); anyone else sees the state alone. No other state shows
it, and a conversation never does.

One click, tap, Return or Space is the Done chip's tap: the same field, the
same `topic.update` (`{state: "done", keep_note: true}`, fenced on `state` and
`waiting_on`), the same answers. The topic then reads Done with its note,
moves into the outcome's Done group in the outline, and the button goes. The
focus, if it was on the button, moves to the subtitle, which now says Done. A
refusal or a lost answer is said in Topic settings, which opens for it. The
button is `web/topic-header.mjs`; the tap is `TopicStatePanel.markDone`.

## The rule for each field

Each control is a field, and every field follows the same small model
(`TopicStatePanel` in `web/topic-state.mjs`): the note, Your part, the
title, the state chips, the people chips and Archive. A field holds where
the person's change began (each key as Core held it, with the topic version
Core said it at), its one save that is out, and whether the person asked for
another.

What the panel shows comes in three parts, each known at the topic version
Core said it at: a read says everything; a committed `topic.update`'s answer
says what the topic itself says (its title, whether it is archived, where it
stands, its note, who it waits on, who said it and when, and whether a
message's reopen stands) and nothing of the open asks or anyone's part; an
answer to Your part says the reader's own part and nothing of the topic. An
answer moves only its own part to its version. A read that left before the
last one shown changes nothing, and one that left before an answer keeps
what that answer said and shows the rest of what it read. A line's change begins at its first key; a chip's or Archive's at
the tap, and it means what the control showed when pressed.

1. A save sends only what that field changed. A chip sends the state, or
   who the topic waits on, and never the note or another line's words.
2. A save is fenced on where the change began. When someone else changed
   that field since, Core refuses it; the panel reads the topic once, the
   line keeps the person's words, and the notice shows the newer words
   beside them ("Someone else changed the note first … It now reads “…”:
   press Return to save yours in its place"). The newer words become where
   the change begins, so the next Return, made once they show, goes in
   their place. If Topic settings was closed, it opens again. The notice
   stays until those words are saved. Escape requests the same save as Return. A save the
   person asked for while the refused one was out is dropped: it was made
   before they saw the newer words.
3. When Core commits the person's save, every field's start that Core said
   before that commit, on the value the save was fenced on, moves to what
   Core saved, so the person's next save is never refused as someone
   else's. A start said at the commit's version or later already shows it,
   or what came after it, and stays. Another answer, to Your part or to
   another field, says nothing newer of the keys it does not answer, so it
   never makes a start look newer than it is.
4. Words equal to where the change began, or to what is saved now, are no
   change: Return, leaving or a tap sends nothing for that field, and it
   follows fresh data again.
5. Fresh data updates a line nobody is editing, and never the words in one
   being edited. The chips always show the topic as it stands.

Each field has at most one save out. A Return, leaving or tap while it is
out waits for its answer, and then only the latest words or tap go, fenced
on the start that answer leaves. Fields are otherwise independent: a tap
never waits for the note. A field whose save would be fenced on a key that
another field's save changes waits for that save: a tap on a topic a
message reopened clears the note, and the state and people chips both set
the state.

### A lost answer

Nothing is guessed from later reads. Every save names its operation id, and
Core runs an operation once and answers the same id again with what it
stored, a refusal too (`view operation` reports the same). When an answer
is lost (the connection failed, or Core answered without an outcome), the
panel reads the topic once to show where it stands and keeps the save as it
was sent. It goes again, as the same command, when the connection is back
(the page's live feed returns, or the browser comes back online), at the
person's next act on that field or on a field waiting for it, or straight
away, once, when the person had already acted again while it was out. Core's
answer to it is the answer: its stored outcome, or, when the first attempt
never reached Core, the outcome of running it now. A first attempt that
reaches Core late runs nothing.

### Limits

Fences compare values, so a change by someone else that puts a field back
to the value a start holds is not seen as a change.

## Tools this topic improves

Below where the topic stands, Topic settings shows the topic's outcome's skills
and tools as chips ([skills-and-tools.md](skills-and-tools.md)), the ones the
topic is about pressed. A tap links the topic to the tool and a second tap
takes it off, each saved at once with `tool.link` (`{tool_id, linked}`),
outside `topic.update` and its fences: saying what is already so changes
nothing. The chip shows its new state at once and, while it saves, keeps the
focus and takes no second tap; a refusal puts it back and says why in the
server's words under the chips. A tool linked to the topic whose home is
another outcome (its record moved) shows as a chip too, so it can be taken
off. The line shows only when there is a chip, never on a Conversation; it is
read with the page and again each time Topic settings opens
(`web/skills.mjs`, `TopicTools`).

## Core: `topic.update`

Besides `topic_revision`, a `topic.update` can be fenced on fields:
`expected.topic_fields` maps one or more of `title`, `archived`, `state`,
`note` and `waiting_on` to the value the sender read. Core refuses it with
`REVISION_CONFLICT` (`current_versions: {topic_revision}`) when any of them
now differs; `waiting_on` compares as a set. A change to a field it does
not name never refuses it. `expected` names `topic_revision` or
`topic_fields`, never both.

A committed `topic.update` answers `{topic_id, version, title, archived,
state, note, waiting_on, state_by, state_ms, state_message_id}`: the topic as
it stands after it, at that version.

`args.keep_note: true`, given with a state and without a note, keeps the
note someone said across a new state. A note a message wrote when it
reopened the topic is cleared, as it is without `keep_note`. Without it a
new state still starts with its own note, as agents and the CLI say it.

The page fences each line on its own field, Your part on its
`responsibility_revision` (see [responsibility.md](responsibility.md)), a
state tap on `state` and `waiting_on`, and the note as well when the topic
was reopened by a message, since Core then clears it.

## Outcome Pulse storage

Schema 107 adds the append-only `outcome_pulses` table. Revisions are
unique within an outcome, and operation IDs are unique per writer.
The schema can roll back to 106 while this table is empty. A later
slice supplies the Outcome Pulse command and view.

## Wheelhouse

An enabled agent that can post in the topic can write its Wheelhouse summary while
the outcome is open and the topic is neither archived nor replaced.
Readers can still see the last summary after writing closes. Write only
what the whole topic can see. The summary is separate from a topic's state,
waits and messages. It sends no deliveries and leaves activity alone.

Send `topic.pulse` with target `{topic_id}`, `expected.pulse_revision`
(zero for the first write) and arguments `{headline, moves}`. The headline
is one nonempty line of at most 140 Unicode characters and one sentence.
Final punctuation is optional. Leave counts of open questions and waits
out of the headline. The status line shows the reader’s current count.
The ordered list of up to three moves
defaults to empty. Each move is `{root_id, words}`, where the words occupy
one nonempty line of at most 100 characters. The root must be a current
public dossier opening in that topic. Even a whisper to the writer is
private. A root held in Edit must wait.

The command returns `{topic_id, revision, changed, writer_id, written_ms}`.
Repeat the same operation to recover the original receipt. A stale revision
returns `REVISION_CONFLICT` with the current `pulse_revision`. Unchanged
words and moves at the current revision keep the original writer and time.

**Update now** on an empty or populated Wheelhouse sends `topic.pulse_refresh`
with target `{topic_id}` and empty arguments. The card supplies the displayed
`expected.pulse_revision` (zero when empty) to avoid requesting an update
after newer words have arrived. Without that field Core uses the current revision.
Theseus privately asks the last writer, falling back to the outcome coordinator.
The recipient must be an enabled agent who can read this topic and receive
a private notice. If neither qualifies, the command returns `PULSE_NO_RECIPIENT`.

The receipt contains `{topic_id, revision, requested, refresh}`. Only the first
request for that revision sets `requested` to true and wakes the agent. Every
reader sees the same `refresh` object with `pending` and `requested_ms` (null
when idle). The dots remain through a repeated write with identical content.
A changed summary clears them. The request leaves the reader's feed and
attention counts alone.

### Wheelhouse heartbeat

Topic managers can set the shared schedule
on an open topic with `topic.pulse_cadence`, target `{topic_id}`, arguments
`{cadence}` and `expected.cadence_revision` from the card. The command returns
`{topic_id, cadence, revision, changed}`. The schedule has its own revision,
starting at zero. The first explicit topic choice sets revision one even
when it matches the default. Repeating that choice leaves its revision alone.

Topics, including Conversation, default to **After activity**. A topic
holding a pipeline piece or release defaults to **By hand**. Existing
summaries without an explicit schedule follow these defaults. Changing the
default leaves quiet topics asleep until someone posts.

- **By hand** (`hand`) leaves updates to **Update now**.
- **After activity** (`after_activity`) requests an update on new public
  writing, at least an hour after the last changed summary. Further messages
  share that deadline. An idle topic or one without an available writer
  waits for new public writing before checking again.
- **Every morning** (`morning`) checks at 7 AM Pacific local time, including
  across daylight saving changes. A late check covers missed mornings once.

The existing runner lease checks up to 20 due topics in time order. Only
a public message still readable since the latest summary can prompt an
update. Whispers, unsent messages and a private update notice never count.
The same pending request covers both scheduled and manual updates.

Read `topic_pulse {topic_id}` for `{instance_id, topic_id, pulse, activity, asks, course, course_missing, refresh, heartbeat, tiles, relevant_versions}`.
The `heartbeat` object gives `cadence`, `revision`, `can_change`, the eligible
`writer_id` (null if none), whether that writer is the outcome coordinator
(`coordinator`), and `next_due_ms`. This time is the earliest eligible update
after activity or the next morning slot. It is null for manual updates or
when there is no time restriction.

`relevant_versions.topic_pulse` tracks the stored revision, starting at zero.
A dossier move, join or unsend can change which links are visible without
changing that revision. Before the first write, `pulse` is null.
Otherwise it contains `revision`,
`headline`, `moves`, `writer_id` and `written_ms`. The view omits moves
whose roots have left the topic, become unavailable or joined another
dossier. Core keeps the original revisions in the append-only
`topic_pulses` table. The schema can roll back while the table is empty.

The same read returns live `activity`, `asks`, `course` and `course_missing`, even before
the first written summary. These fields belong to the current reader and
can change without a new summary revision.

- `activity.start_ms` and `activity.end_ms` span the last 24 elapsed hours
  through the instant of the read. `activity.buckets` holds 24 message
  counts, oldest first. Each hour includes its start. The last also
  includes the exact read time. The client can label those instants in
  local time, including a skipped or repeated hour.
- `activity.dossier_births_ms` gives the send times of the counted messages
  that currently open dossiers, oldest first. Joined roots are replies.
- Core walks the topic's messages newest first. Unsent messages are absent.
  A whisper contributes only to its recipient. Only the newest 3,000
  eligible messages in the window count. `activity.capped` is true when
  another eligible message falls in that window.
- `asks` contains the reader's own open entries from `topic.asks`, including
  each `since_ms`. Older asks remain until answered, even outside the chart.
- `course` lists up to five next steps from the 50 most recently active
  open dossiers this reader can read. Each line has `root_id`, `title`,
  `next`, `source` and `waits_on`. A dossier contributes its first unmet
  cover wait, then falls back to its Next row or its Now row. For a
  linked Ask, `waits_on` gives the actor ID of the person asked that
  question. For a manual wait it gives the outcome owner's actor ID.
  For `next` or `now` it is null.
- Waits on the reader come first, then other waits, then Next and Now
  together. Within each group the newest visible message in each dossier
  determines the order. A private reply can change that order only for
  its participants. The activity chart's 24-hour window does not apply.
- `course_missing` counts dossiers in the same 50 that have no cover or no
  actionable step. Steps beyond the five shown still count as present.
- `tiles` gives details for the first nine open dossiers in the reader’s
  Dossiers order. Closed stars and the Notices group are skipped. A lone
  notice stays in place. Each entry gives `root_id`, visible `replies`,
  the latest visible message time `last_ms` (null if untimed), and the
  cover’s `now` text (null if absent). A held root has no detail entry.

The topic summary shows the headline, writer, time and 24-hour sparkline.
The schedule follows Start before the first summary and the refresh button
in the byline afterward. Topic managers can open the schedule menu. Other
readers see the current schedule as text. Read-only topics omit both the
schedule and refresh controls. Questions and Moving are available even
before the first write.

In Feed and on the One-Dossier caught-up page, **Dive deeper ›** opens
the full Wheelhouse in place. **Lighter ‹** returns to the summary. A topic
starts light and shares its saved choice across both views. Its full view
shows the open dossier count, activity, Course, Log and active workers.
In both topic and outcome Wheelhouses, Course shows a waiting Ask as
plain text. Inline links show their labels, and the whole step opens
the dossier. The question card above keeps its own working links.
Both depths keep questions and their answer buttons in the card, even
before the first summary. The question count on the caught-up page opens
the dossier. If switching fails, the current card and saved choice stay
in place and the same button offers **Retry**.

The outcome’s Conversation starts with the full outcome Wheelhouse, including
its topic grid. Folding it keeps the outcome summary and questions. Both
depths use the same scope for updates, schedules and answers. This browser
remembers the choice separately for each reader and topic or outcome.

The status line shows how many questions need the reader’s answer, or
**All clear**. In both topic layouts, a question card shows the writer,
time, question and available answers. **Reply…** opens a written reply to
that question. **More** reads the individual message to show the explanation,
links, attachments and a link to its dossier. **Less** closes the details.
A summary refresh uses the viewer’s named waiting messages and keeps open
details for unchanged questions without reading their full text again.
Moving lists unread dossiers first. A gold folder and bold title mark each
unread dossier. Other Working dossiers follow with muted folders. Each
group keeps Dossiers order. Show all reveals titles beyond the first six.
In Feed, a live refresh of an expanded list
keeps up to 40 current titles open. If more remain, **+ N more** opens
the complete list again. Only an explicit expansion loads continuation
pages for Moving. The footer opens Dossiers and counts
the other open dossiers, excluding closed stars and the Notices group.

### Coming up in the rail and Wheelhouse

A muted clock beside a topic lists up to three things due in the next
24 hours. Hover over the clock or focus the row with the keyboard to see
the times. A confirmation that needs your answer says “waiting on you”.
The clock uses the [topic list’s entries](dossier-covers.md#coming-up)
without loading each topic separately. The Wheelhouse shows the
first line of each Ask beside its type label.

The topic Wheelhouse shows the next three entries after Moving. The outcome
Wheelhouse includes the topic names and the total for the outcome. Each uses
one scoped `coming_up` read with a limit of three. These lists can look
further ahead than the rail. **N more in For you ›** opens the reader’s list.
Follow a row to its Wiki, snoozed Ask, deliverable or cover action. On a
cover the link focuses the schedule chip, or the action row if the chip
is unavailable. Opening the link leaves the action idle.

### Outcome Wheelhouse

Read `outcome_pulse {workspace_id}` as the owner or a member of the outcome.
The view returns `instance_id`, `workspace_id`, `pulse`, `activity`, `asks`,
`course_kind`, `course`, `course_missing`, `refresh`, `heartbeat` and
`relevant_versions.outcome_pulse`. The revision starts at zero.
Each move includes its current `topic_id` on read. The
24-hour chart counts the newest 3,000 eligible messages across the outcome,
with the same recipient-only whisper rule and cutoff as a topic. Each open
For you question includes its `topic_id`, `root_id`, `message_id`, `actor_id`,
`by`, `since_ms`, `excerpt` and `withheld`. A question can outlive the chart.

The live `course` contains at most five entries, even before the first
summary. The chart's 24-hour cutoff does not apply.

- With an enabled pipeline, `course_kind` is `pipeline`. Entries contain
  `number`, `title` and `section` in pipeline order, Now followed by Next.
  Finished items are skipped. An empty pipeline gives an empty list.
  `course_missing` is zero.
- Otherwise `course_kind` is `topics`. Core takes the first Course line
  from each readable open topic in the flat topic list's order, skipping
  Conversation, Done and archived topics. Each line adds `topic_id` and
  `topic_title` to the topic Course fields. Reader-specific waits keep
  their priority within the topic. Core stops after five lines or 50 topics,
  checking up to 3,000 visible messages and 50 open dossiers per topic.
  `course_missing` sums the dossiers without a step in those checks,
  including topics that supplied no line.

Use `outcome.pulse`, `outcome.pulse_refresh` and `outcome.pulse_cadence` with
target `{workspace_id}`. Arguments, revision checks and receipts follow the
topic commands with `workspace_id` in place of `topic_id`. An agent writes as
itself and supplies public dossier openings from this outcome. Only the
owner or a coordinator with read access can change the schedule. Update now
and the heartbeat share one private notice per outcome revision, delivered
in Conversation to a writer or coordinator who can still read the outcome.
The outcome schedule still defaults to **By hand**. Choosing its current
setting leaves the revision alone. Conversation's own Wheelhouse has a
separate revision, schedule and request.
