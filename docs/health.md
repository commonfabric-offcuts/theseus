# The Health page

One page says whether Theseus is working, from Core's own facts: the agent
runner, the server, each agent's waiting work and wakes, the Mac's load, and
the latest release. Something unhealthy is said in plain words at the top,
with why. It exists because the runner stopped twice on 6 November and nobody
saw it, and because every wake to the three Codex-queue agents failed for 18
hours after the ChatGPT app was closed, with 129 to 162 messages waiting for
each, and nobody noticed.

The Health view reports agent length overrides in `agent_prose_override` as a
count and the last use in milliseconds. The CLI shows this line after the
first override. Only committed uses count, including edits. Health omits
the text of the message and the reason for the exception.

An agent's Health row shows how many new sends Core refused for a question in
a Tell to a person or an Ask to a person without choices or Go ahead. The
`health` response includes these as `ask_refusals.question_in_tell` and
`ask_refusals.choices_needed` on affected agent rows. Counts survive restart,
count each recorded operation once and include no message or recipient text.

For readers of the release pipeline, `health` includes `lane_busy` on an
agent's row when its own `piece --take-next` was refused with `LANE_BUSY`.
The object contains `workspace_id`, `lane` (the row's `actor_id`),
`operation_id` and `recorded_ms`. Core keeps only the latest refusal per
outcome and lane. A new lane binding clears it. Replaying a saved operation
neither refreshes nor restores it. A watch can deduplicate by outcome, lane
and operation ID. Check Next separately because Core checks the lane first,
even when the queue is empty.

Runner catch-all pauses include the safe originating exception class and a
bounded diagnostic beside the reason (1038). Core keeps the diagnostic with the
pause and transfers it to the previous run on acquisition. Its existing guard
generation fences the record, so an older-code reacquisition cannot reuse stale
detail. Arbitrary exception text, paths, bodies and tokens never appear; unknown
text is withheld. If a pause cannot be written, the process result says so with
both safe causes, rather than claiming Health kept an unwritten fact.

## Where it is

Open **Settings → Health** on any page, or follow `?health` to open the
same section over Outcomes. Closing Settings returns to the underlying
page. The Settings button and Health entry share one alert light. The
entry keeps its status in words for assistive technology. On a phone,
**‹ Settings** returns to the section list. Search matches the standard
Health row titles and titles from the last Health read, without requesting
Health on each keystroke. Full Health reads follow changes only while
the section is showing. Agents read the same thing with
`aim-next health` (docs/agent-cli.md).

An agent's line shows chips for its current recorded roles. The
`health` response carries those role keys on each agent. Role changes
appear with the next Health read.

When the release pipeline has several eligible Audit holders, `queue_audit`
lists their display names with the primary first. Health and `aim-next health`
show this as a regular Audit line. A missing Audit or Design assignment
appears in the review warnings.

The header links to Work through Theseus at `?work-through`. The same
`health` view supplies `work_pipeline_id` for the enabled release pipeline
when the reader can read its outcome. It supplies null when no such outcome
is available to that reader. The canvas reads its counts and events within
that outcome and pauses while the tab is hidden. Addressed messages fall
into the recipients' last recorded stations when the fall starts.
Asks is the fallback for an actor without a recorded seat. A dossier
starts at the station of the actor who wrote its first public reply.
Seat changes take effect on the next drop. An arrival pulses at the
station reached. Dossiers and Notebook
pages settle on their shelves, each keeping its newest 24 balls.
Untimed Notebook pages follow the recorded creation order. After a tab
returns, untimed pages from the first catch-up settle without motion.

Pointing at or tapping a ball shows its details below the canvas. The
detail line uses titles already read with the current trays and pieces.
For a selected item outside those reads it asks Core for that item.
The line also shows the recorded seat for that piece at its station, or
the tray or release it has reached.
Counters follow the replay and then the live feed. A keyboard-readable
list summarizes the stations, trays and shelves. Pause holds the frame.
Reduced motion shows settled positions without spin or pulses.

### Host attention

The agent `tony-hands` can set or replace one board-wide alert with
`aim-next attention "The runner stopped before it could deliver messages."`
and remove it with `aim-next attention --clear`. Use one nonblank line of
at most 160 characters, suitable for everyone who can read Health. Only
the host agent can write this alert directly. Delegation is unavailable.

The Core command `health.attention` takes an empty target and one argument,
`text`, a string to set or null to clear. It returns `active`, a boolean.
The current line lives in the instance's metadata. While set, the `health`
view includes `host_attention` with the writer’s `actor_id`, the time of
the latest write in `set_ms` and the line in `text`. Health shows the writer,
local time and line first. `aim-next health` leads with the line alone.
The committed light and `health_light` carry only the
`host_attention` key in `red` alongside any other active keys. That key
turns the board's paper boat tab icon red through the existing live feed.
Clearing it restores the current waiting highlight or the plain green tile.
There is no extra poll or automatic message to a team.

### Codex account quotas

Health groups hosted seats that share a Codex home on one account row. It
labels the row with the seat IDs. Account addresses, credentials and Codex
home paths stay out of the Health response.

The hosted app-server supplies the default Codex quota's window percentages
and reset times. The runner reads them on sign-in and every 30 minutes and
accepts changes from the app-server in between. Core keeps a bounded pair of
readings for each window of the same signed-in account. An update to one
window leaves the others' reading times alone. A partial update can use
the known reset and duration from the same window. When those are missing,
the host reads the full snapshot again. A quota reset, a decrease in usage
or a changed account starts a new comparison. If Codex withholds the account
identity, the host collects readings for the current child without carrying
that trend to its successor. With at least 30
minutes of increasing usage between readings, Health estimates when the
window will reach its limit at that rate. It shows the earliest estimate
that falls before a reset and warns when it is within 24 hours. If an
account has reached its limit, Health names the reset when all reached
windows are due to reopen. Readings older than 90 minutes, or a window
whose reset has passed, do not produce estimates. If the host cannot supply
a reading or there is not enough history, Health says so.

The `health` view returns `codex_quotas` with each row's `seats`,
`observed_ms`, `windows` (duration, percent, reset and optional estimated
run-out), derived `status` and `resumes_ms` when the quota has been reached. The page and `aim-next health` use these
facts for the same estimate and warning.

### What the link shows

Every answer the link has is tied to the commit it is true at, and what it
shows is one pure function of what it has (`standing` in
`web/health-light.mjs`):

- Core keeps what is red with every commit, in the same transaction, as its
  last write (metadata `health_light`, `{red, seq}`): it is read after every
  other write the act made, the notices it posts included, and kept with the
  number of the commit it is true at, so it is what the views answer at that
  commit. The live feed sends it with that number:
  `{"seq": N, "health": {"red": [...], "seq": N, "release": null}}`.
  A notifier can put a public release observation in the kept light.
  The stream carries the phase, release number, commit, start time,
  applicable failure or live time and optional build and dossier.
  An explicit null means no notice. The link and release observer use
  this frame without a second read. An older stream carrying only red
  keys updates the link. The opening and visibility reads still check
  for release notices on those servers.
- A commit the feed sends without it (an older server, or a commit that did
  not settle what is red, such as a migration) is read through the
  `health_light` view, whose answer names the commit it was read at
  (`commit_seq`). Its reads run one at a time, one more for any commit that
  comes while one runs, and each answer is taken as it comes, by its commit:
  a commit during a read never throws an answer away. A server whose reads do
  not name their commit is taken as of the commit known when the read began.
- The link shows the answer with the highest commit it has: a feed answer
  only when it is newer than the one it has, a read when it is at least as
  new (a read at a commit is taken after Core kept what was red at it). It
  never shows an older one.
- During an update or reconnect on an open page, Health keeps its last
  text and colour. The dot beside Theseus shows the connection status.
  Health paints from its newest answer when the connection returns. A new
  build adds “Theseus updated” and Reload to the Connection panel.
- Outside that window, while the live feed is down it says "Health · couldn't check", in the alert
  colour, since something may be red that it cannot see. When the feed comes
  back, its first number is the floor: an answer from before it is not shown
  as current, so until an answer at that commit or later arrives (on a
  current server, that first message itself) the link says "Health ·
  checking". If no commit was missed, the answer it has is at that commit and
  stands.
- Until its first answer it says "Health · checking". After a read that
  fails, or answers without a list of what is red, it says "Health ·
  couldn't check", unless the feed is live and the link already holds an
  answer at the latest commit it knows of, from the feed or from a read,
  whether that answer came before or after the read that failed.

On a server that offers no live feed, the link, like the page, is read when
the page opens and when it comes back into view.

## What is red

One rule in Core (`_health_reds` in `health.py`) decides what is red; the page
and the link both read it, so they cannot disagree. What the team is told is
drawn from the same facts by a rule of its own (below):

| key | red while |
| --- | --- |
| `runner` | no runner sends wakes: it paused, ended (killed, failed, lost its lease, or the server saw it go), was stopped and no runner has taken the role since, stopped renewing without saying so, or never ran here while a woken agent has work on the record |
| `failing:<agent>` | `failing_after` (3) attempts in a row to reach that agent did not get through (below) |
| `parked:<agent>` | it has left its last three attempts unanswered (below) and work on the record waits for it |
| `owner_signal` | a configured recipient has a Signal batch waiting to retry |

The Signal queue lists each configured person's counts for waiting, sending,
retrying, and unconfirmed deliveries when they have work in the queue. The
`owner_signal.recipients` view field carries each person's actor ID, name, and
counts. The existing top-level counts are totals across those recipients.

The Mac's load is read when the page reads it, not recorded by any act, so it
is said at the top of the page when it is above the core count but never
lights the link or posts.

The runner samples free space on the instance database volume and reads the
Mac's power source and internal battery percentage once a minute. Health
shows the space available to the runner, the disk floor and the recent drop
in decimal GB/min between valid samples. A whole local comparison holds a shared
host lock. While it runs, Health keeps the most recent disk reading from outside
the comparison and defers the disk-floor alert. Power readings continue. A
deferred disk reading becomes stale after three minutes without an idle sample.
An instance can set its floor in
`machine-health.json` beside the database, for example
`{"disk_floor_gb": 50}`. An absent or invalid setting uses 50 GB (50,000,000,000 bytes).
Set `disk_cleanup_topic` to the topic ID of the filed test-file cleanup work
to link that item from the day cover's disk warning.

When the source changes from AC to battery, the battery crosses below 30%,
or free space crosses below the floor, the runner queues a Health notice
through the configured owner Signal sender for Tony. The first valid
reading for each sensor establishes its baseline. Unknown readings do not
reset it. Each crossing and its notice are committed together, so reopening
the runner on the same database cannot queue the same crossing again. The
usual batching and receipt handling apply. Health notices link to Health.

### A hosted seat that cannot be woken

When a hosted claim with work waiting settles as `unavailable` or `error`,
Health starts a 15-minute clock for that agent. It counts further refusals
and keeps the latest fixed reason. Busy claims, expired leases, traffic to
a turn that is still running and a failed turn itself do not start this
clock or increase the count. An empty queue or a deliberate Stop cancels
the clock before a page. A restart, connector check or replacement thread
does not reset it. Health keeps the deadline even when no new claim arrives.

If work still waits at the deadline, Theseus sends a private notice to
`tony-hands` in an open Conversation the operator can read, preferring the
release outcome. It also queues a Health notice for the hosted owner's
configured Signal sender. Seats without owner controls use the instance
owner channel. A named owner's notice never goes to another sender.
The configured iMessage assistant goes first when several seats are due.
Private work qualifies for the timer. Only the on-record count, seat,
failed wake count and fixed explanation go in the notice. An unknown
reason gets a generic explanation. No message or connector details travel
with it.

Each channel gets one notice per outage. A missing route retries after
a minute while work waits. Core commits each successful post or queue
entry with the incident. Signal uses its usual batching and receipt rules.
After a page, draining the queue does not announce recovery. Only a wake
that gets through closes the outage. For a hosted turn that means the
agent acts in it or it completes. A handoff alone leaves the outage open.
Health queues one recovery per notified channel and can retry it for up to
24 hours. Ending the seat closes the record silently.

Each seat keeps its latest notice identifier. A recovery displaces a delayed
outage alert. A later outage that reaches 15 minutes displaces any pending
recovery on both channels. Signal checks the identifier before it claims a
batch and again before sending. A queued or definitely refused alert can
travel above its recovery in the same message if both fit. An uncertain
receipt stays on file and its text is never replayed. Other seats in a retry
batch keep their notices and timing.

An attempt is left unanswered when it got through to the agent with work
waiting (below) and the agent recorded no command after its wake began: a
notice accepted into its chat with work waiting, or a hosted turn that was
given work still pending and completed with no command from the agent while
it ran or while the claim that handed it was out. Core keeps that count per
agent in `wake_facts` (`unanswered_wakes`, `unanswered_since_ms`, and
`acted_ms`, when the agent last recorded a command while a claim of its was
out; each running turn keeps whether the agent acted while it ran), and only
two things move it: an attempt left unanswered adds one when it settles,
and the agent's own recorded command clears it. Each is final when it is
recorded, so the count is never taken back: a hosted turn is counted when it
ends, not when it is handed its work; a turn Codex ended failed, lost or
interrupted did not get through (below), so it is never filed as the agent
not answering, and never as the agent answering either; and a turn handed
nothing still pending (the owner took the work away between the claim and
the hand) left the agent nothing to answer. The scheduler keeps a count of
its own for when to stop waking a silent agent (docs/effects-runner.md,
"Unanswered wakes"), which also moves for its own reasons (it clears when
nothing waits, as when the owner takes the agent off a topic). Health never
reads it, and the page never says what the scheduler will do: it says how
many wakes reached the agent and since when.

A runner that stops gracefully keeps as its end when wakes last went out: the
stop itself, or, for a runner whose lease had already run out unrenewed (a
hung runner then sent TERM), that lease's end.

## Attempts, and why one did not get through

What Health counts is attempts to reach an agent, never the messages around
them. An attempt is one claim the runner settles itself, or one hosted turn
with every hand it took: the claim that started it and each claim whose work
was steered into it. However many messages were steered into a turn, it is one
attempt; a hand to a turn that had already ended joins an attempt already
settled. Each attempt counts at the moment it happened, never at the moment
something else happened to settle it.

Health never guesses which turn a claim came from or whether a turn still
runs: Core cannot tell either, and the rows it lists as running can outlive
the turns themselves. Who ends a turn in Core is whoever learns it ended:

- the Codex host, when Codex says so (`turn/completed`), when a resume finds
  the thread's last turn ended or gone, and when the Codex process running it
  exits or is ended (`lost`, for a turn still running then);
- Core itself, when Codex takes a hand into another turn on the same thread
  (`finish_wake` with `handed`: a turn started, or a steer into a turn a
  history read named): Codex runs one turn on a thread at a time, so every
  other turn Core still lists there ended, as far as anyone knows, by then.
  Core ends it `lost` at that hand, through the same path as a turn's end,
  before it records the new turn. This is how a turn the host gave up on
  ends: the host lost it and started another (a steer into it refused as "no active
  turn", or one the history listed in progress), or Codex ended it with a
  status the host does not know, or a re-read found it ended. Core ends it
  there rather than the host at each place it stops running a turn, because
  every such path reaches a hand into another turn on the same thread, and
  the hand is the one fact Core records for all of them: no path the host
  adds can leave the turn open past it, to be dated hours later when the
  process exits.

A turn the host stopped running without an end (Codex closed the thread
mid-turn, `thread/closed` or a status of `notLoaded` or `systemError`) stays
open until Codex takes a hand into another turn on its thread, a resume of
the thread settles it, the process exits, or the next runner ends it
(`lost`). So the facts come from who knows them:

- **Which turn a claim came from** is said by the Codex host when it settles
  the claim (`finish_wake(..., from_turn=)`), and only when the claim did come
  from a running turn: Codex said that turn cannot take more work (a compact
  or review turn refusing a steer into it, `busy`/`not_steerable`), or the
  Codex process running the thread exited or was ended for an answer Theseus
  does not understand (`child_exited`, `protocol_error`), which ends that
  process's turns `lost` in the same handling. Such a claim joins the turn it
  names while Core lists that turn as running: it is traffic to a turn already
  reaching the agent, the turn decides it, and one Codex fault is one attempt.
  Every other claim is an attempt of its own, whatever Core lists as running:
  Codex refused the steer without saying the turn runs (`steer_failed`),
  refused a turn/start (even as not steerable: that is a turn of Codex's own),
  would not resume the thread, resumed it with other settings, says it is not
  loaded, could not be started, or a notice went to the agent's chat. A claim
  that names a turn Core no longer lists joins nothing. A claim nobody
  settled (`expired`) named nothing, so it counts, at its lease's end.
- **Whether a turn got through** is said by the agent: only an agent a turn
  reached can act while it runs, so the first command the agent records while
  a turn of its runs gets that turn through, at that moment
  (`_health_acted`). An act recorded once Codex has started the turn but
  before the runner records the hand counts for that turn, when the hand is
  recorded: the claim was out, so it came after the wake began. A turn Codex
  completed got through when it ended. A turn that ended `failed`, `lost` or
  `interrupted` with no act while it ran did not get through, at its end; one
  the agent acted in already counted, so its end adds nothing, however late
  it comes.

Each attempt comes to one fact (`claim_attempt`, `act_attempt` and
`turn_attempt` in `health.py`):

| attempt | got through | did not, with why |
| --- | --- | --- |
| a claim that names no running turn | it settled `accepted` (its notice is in the agent's chat) or `queued` (an earlier one still waiting leads there), when it settled | it settled `error`, `unavailable` or `busy`, with the runner's own fixed code for how it went, when it settled; or `expired` with its claim, when its lease ended |
| a hosted turn | the agent first recorded a command while it ran, then; or it ended `completed`, then | it ended `failed`, `lost` or `interrupted` with no command from the agent while it ran, with Codex's own code for why |

A steer a completed turn never read is work the scheduler hands again
(docs/effects-runner.md), not an attempt that failed. A turn that did not
complete is an attempt that did not get through, not an agent that chose not
to answer: Codex did not run it. While a turn runs and the agent has not acted
nobody knows whether it gets through, and the page goes on saying what the
settled attempts say.

What Core keeps per recipient in `wake_facts` is a pure function of its
attempts by when each happened (`settled` in `health.py`): `reached_ms` (when
one last got through), `failed_wakes` (the attempts since that did not),
`failing_since_ms` and `failed_ms` (when the first and the latest of them
happened), `failed_outcome` and `failed_reason` (the latest failure's code),
and the unanswered count above. Every attempt that gets through is settled at
the moment it happens, so none is older than one already kept; only an
expired claim is settled after it happened, and one older than the last
attempt that got through is not one of the failures since. It is kept as
each attempt settles, so the page reads one row per agent however long a
failure runs. The runner
settles each claim with its own fixed code (`finish_wake(..., reason=)`:
`broker_exit`, `deadline`, `route_unavailable`, `child_exited`, `start_failed`
and the others in `wake_adapter.py` and `codex_host.py`, and the wake helper's
or Codex host's own refusal, such as `codex_spawn` or
`codex_version:0.167.0-alpha.3.2:0.163.0-alpha.10.2`, the version Codex
reported and the one reviewed (docs/codex-broker.md); letters, digits and
`_ . : + -`, at most 128; never local text), and
a turn that did not complete keeps Codex's code (`codexErrorInfo`, as
`serverOverloaded`), said in words after how the turn ended ("its Codex turn
failed (server overloaded)", `TURN_WHY`). `WHY` in `health.py` says each
runner code in words ("the helper that puts a wake in the Codex app's queue
failed (it exited with an error)"); the view sends those words as
`failing.why`, and the page, the command line and the notices all say them.
Failures from before Core kept the code say so. A version refusal says both
versions: "the Codex app is now version 0.167.0-alpha.3.2, but Theseus has
been reviewed only with version 0.163.0-alpha.10.2: a new Codex version needs
a review before wakes resume".

For an agent woken through the Codex app's queue, the page, the command line
and the notices add "look there first: is the ChatGPT app open?" only when
that is where the cause may be (`failing.ask_app_open`, `APP_OPEN_REASONS`):
the helper could not start Codex (`codex_spawn`) or got no answer from it
(`codex_no_answer`, `deadline`), or no reason was recorded (none, or the
anonymous `broker_exit` every failure had before the helper named its
reasons), so an older record reads as it did. Every other reason names its own
cause, and the question would point away from it. A page reading an answer
with no `ask_app_open` asks, as it did.

## Telling the team

What the team is told is a second pure function of Core's facts and the time
(`_health_told` in `health.py`), never of what was told before: the
*conditions* of the runner and of each agent, not the traffic around them.
When it changes, Theseus posts one notice to the team with the difference, in
the act that changed it, or at the moment Core kept for it when no act comes;
never on a timer of its own, and never again while nothing changes.

| told | while |
| --- | --- |
| `runner` | it is paused or ended (killed, failed, lost its lease, or the server saw it go): at once. It was stopped, or stopped renewing, and no runner has taken the role for `HANDOVER_MS` (two minutes, the longest lease a runner may hold) since wakes last went out |
| `failing:<agent>` | `failing:<agent>` is red: its last `failing_after` attempts did not get through |
| `parked:<agent>` | it has left its last three attempts unanswered, whether or not work waits for it at the moment |

- **Why not the red keys.** Two of the reds depend on whether work waits:
  a runner that never ran is red only while a woken agent has work, and a
  parked agent only while work waits for it. Work comes and goes with every
  batch, so telling those reds would tell the team its own traffic back, a
  false "running again" when agents answer with no runner at all, and the
  same pair again with the next batch. What is told depends only on the
  subject's own facts, so it changes only when they do: for an agent, whether
  it is enabled, its attempts as each came out, and its own acts. How many
  messages were steered into a turn, or refused by it while it ran, is
  traffic too: a turn is one attempt.
- **A runner that never ran is not told.** It is red on the page and the
  link while a woken agent has work, since wakes that are needed are not
  going out. But nothing about it changed: the instance was never given a
  runner, so there is no stop to report, and the only thing that moves it is
  the work. When a runner first takes the role, nothing told ends.
- **When.** Every act that commits ends its own transaction with
  `_health_commit`: each recorded command, each runner act (a settlement, a
  claim that finds an expired one, a pause, an acquisition, a renewal, a
  stop), each recorded runner exit (the supervisor's, or the server's when its
  live feed sees the runner process end), each operator write, and the
  server's settling at Core's kept moment (below). It compares what is told
  now with what was last told (metadata `health_announced`, always what the
  rule gave at the last settling, with each open notice's ID by outcome) and
  posts only the difference; then it
  advances the commit and keeps what is red, read after those notices, since
  a notice can be work that lights a red (below, "Who is told").
- **What it says.** What is told now and was not, then what was told and is
  not, in words drawn from the facts now: a runner back is "running again"
  (it is told only once it had run and stopped); an agent whose wakes get
  through "can be woken again"; one that acts "is answering again"; one
  disabled "was disabled, so it is no longer woken". A deploy hands the role
  to the next runner within seconds, so its stop and start tell nothing; a
  stop that no runner follows (a deploy refused after it stopped the runner,
  a runner sent TERM, which the supervisor does not restart) is told ("The
  agent runner was stopped and no runner has taken its place"), and a runner
  that takes the role later is told once that wakes are going out. A deploy
  whose stop, backup, migration and start take longer than the two minutes
  is told as a stop and then as running again: both are true.
- **With no act at all.** Some changes come with no act and no commit: a
  runner that stops renewing while its process lives (hung) has no exit to
  record, and a stop that lasts makes no more commits. Every settling keeps
  the next moment what is red or told would change by itself (metadata
  `health_due`: the running runner's lease's end, or when an absence will
  have lasted). Whatever act comes first settles it; with none, the server's
  live feed waits no longer than that moment and asks Core to settle on a
  commit of its own (`settle_health_due`, docs/effects-runner.md), so every
  page's link reads it from the feed and the team is told. A hung runner
  lights the link at its lease's end and is told two minutes later as "The
  agent runner stopped answering (its lease ran out and it did not renew
  it)"; a recorded exit or stop that follows is the same absence and posts
  nothing more. A server that was down too (a refused deploy stops it)
  settles it when it starts, and so does any agent's act through the command
  line meanwhile. A server whose live feed could not start (no native watch)
  has no one to settle a moment that passes with no act: the page and the
  link read it live whenever they read, and the team is told by the next act
  of anyone; the page's server line says it has no live updates and what
  that means.
- **Who.** Theseus itself, as the member `theseus` ("Theseus"), registered
  disabled with its first notice: never on a team, in a list of people, or
  woken, and never a person or agent who did not write the words. If someone
  registered a member under that name first, no notice is posted as them.
- **Where.** The conversation of each outcome the change concerns: an agent's
  change, every outcome that agent is on the team of or coordinates; the
  runner's, every outcome of an agent it wakes. One notice per outcome holds
  every change that concerns it, says what went red and why in plain words
  with no clock time in it, and points to the Health page and `aim-next
  health`. It is nobody's request, so it is not an item of the conversation.
  If every condition clearing in an outcome has the same available outage
  notice, the recovery goes in that dossier. A notice covering a new outage
  or several different old outages, or one with no available outage notice,
  starts a new dossier.
- **Who is told.** The outcome's coordinator gets it as work, unless the
  notice is about the coordinator; whoever a notice is about gets it settled
  (it would only be more work that cannot reach them), and so do the people
  in the conversation, who see the link light. An active agent coordinator
  gets work when the runner recovers, or when it stops and the coordinator
  has no runner route. A simultaneous agent-specific notice about that
  coordinator still settles their copy.

## The views

`health_light` (no arguments) returns `red`, the sorted keys of what is red,
and `commit_seq`, the commit the answer was read at. A current public
release observation, when present, travels as `release`. The link reads it when
the page opens, when it comes back into view, and for a commit the live feed
sent without what is red.

`health` (no arguments) is one read. Every enabled member may read it. It
returns:

| field | meaning |
| --- | --- |
| `red` | the keys of what is red, as `health_light` gives them |
| `runner` | the `wakes` view's runner light (`live`, `state`, `reason`, `since_ms`), plus `why` (an ended runner's verb, "was killed", or a pause's cause, "an operator paused it"), `started_ms` (when the current or last run took the role), `resumed_because` (`cleanup_confirmed` when the supervisor resumed a cleanup pause), and `prior`: `{state, reason, ended_ms, why}`, how the run before it ended (`stopped`, `exited`, `paused` or `unrenewed`), from `runner_prior`. A pause records `ended_ms`, so `since_ms` says since when it has been paused |
| `agents` | every enabled agent (at most 100): `route` (`codex_queue`, `codex_hosted`, `other`, from its route pin, this binding's first; `null` with none), `waiting` and `waiting_since_ms` (pending deliveries in live groups and the oldest one's send time; another agent's whispers are not counted for the reader), and for a scheduled agent `next_due_ms`, `reached_ms` (when a wake last got through), `failing: {count, since_ms, outcome, reason, why, ask_app_open}` while `failing:<agent>` is red, `not_answering: {count, since_ms}` while `parked:<agent>` is, and `waking` while a claim is out |
| `failing_after` | the number of attempts in a row that did not get through before an agent is said to be failing (3) |
| `release` | the latest release record: `release`, `commit`, `deployed_ms`, `items`, `source`, `check` (the release check's `finished_ms`, `commit`, `python`, `node` and `native` counts; `null` when the record keeps no release check's counts, as a release from a merged train does), `train` (for a release deployed from a merged train, docs/tools.md "A merged train": its `kind`, `ordinary` or `judged-first`, and `judgment`, `pending` until its hosted judgment is attached or `judged`, with `succeeded` and `total` counting its runs and checks whose conclusion is success; `null` for any other release), and `scoped` (for a release deployed on a scoped run, docs/tools.md "A small fix": `ran`, the browser steps it ran, `steps`, how many there are, and `judgment`, `pending` until its full run is attached or `judged`, with `succeeded` and `total` as for a train; `null` for any other release), or `null` |
| `machine` | Current `load` (1, 5 and 15 minute averages) and `cpus`, each `null` when unavailable. The runner sample adds `sample_ms`, `sample_stale`, `disk_free_bytes`, `disk_drop_gb_per_min`, `power_source` (`ac`, `battery` or `null`) `battery_percent`, and `charging`. Unavailable values are `null`. `disk_floor_bytes` and `battery_floor_percent` give the thresholds. `refresh_in_ms` gives the quiet Health page a refresh interval |
| `live_pages` | `active` counts live page connections across both listeners, `limit` is their shared cap (40), and `peak_today` is the highest count since local midnight. The server saves these totals beside the database at startup and when a page connects or disconnects. On the first available server tick after midnight, it saves the number of pages still open as the new day's peak. The saved peak survives a same-day restart. An unavailable sample gives `null`. |
| `schema_version`, `read_ms`, `commit_seq` | the database version, when the view was read, and the commit it was read at |
| `refresh_requests` | up to five readable requests open for at least ten minutes, newest first. Each row names the requested `kind` (`cover_refresh` or `message_refresh`), `agent`, `topic_id`, `message_id`, `topic_title` and `requested_ms`. Completion follows the changed cover or message revision. Inbox acknowledgement leaves the request open. |
| `owner_posts` | up to five readable public Asks written by the release pipeline's owner by hand, still open for the addressed agent after five minutes, newest first. Each row includes `agent`, `topic_id`, `message_id`, `topic_title`, `sent_ms`, `owner_name` and up to 40 characters of the post's authored words in `post_preview`. Each recipient's answer clears their own row using the same Ask state as the topic. An addressed agent can also use `answered-in POST ANSWER` to clear their row with a later answer in another dossier. An inbox acknowledgment alone leaves it open. |

`aim-next health --capacity` explicitly asks for the Core capacity report. The Health
view accepts `capacity: true` and an optional `topic_id` for this read. It
returns `core_capacity` rows with a limit name, a description, a scope,
`count`, `limit`, `percent` and `status`. Usage warns at 80% and is marked
at capacity at 100%. Counts above the limit are reported as a lower bound
when the indexed probe stops at limit + 1. The instance rows are aggregate
operational counts and include no record IDs, names or message content.
The stage and target counts include only records with an Ask in the readable
outcome, using the release outcome by default. The front-page limit applies to
the reader's open dossier roots in one topic. Its history budget counts messages
the reader can see, including their own whisper conversations. Use
`health --topic TOPIC` for a different readable topic. By default, the report
uses the active topic with the most public messages in the readable release
outcome, using its saved summary.
Above 1,024 active topics or without a readable default, the report asks for
a topic explicitly.
The outcome probes bound the history they can inspect before counting the
matching rows. If an outcome history or the chosen topic's message history
exceeds its read budget, that count is unavailable. Routine CLI and page Health
reads, normal topic reads, the rail and the committed Health light do not run
the probes or cache the report.

For either watcher report, `more` means additional matching rows are waiting.
Health links to the source and shows the reader's current authorized view.
Both supply a red key to the committed Health light while an overdue wait
remains. Core records one notice in the source topic after 15 minutes for an
open Ask and after 10 minutes for a refresh request. Tells stay quiet. The notice's query
link opens the public source. The alert clears with the underlying
write or direct reply, even after delivery acknowledgement. Existing overdue
waits are listed on upgrade. An Ask that the old watcher closed on a partial
reply still appears if it is open. If its notice threshold had already passed
at rollout, Health leaves it in the list without posting a catch-up notice.
Private messages stay outside this notice path.

Once every 24 hours, Health sends a private notice to each outcome owner
with open waits on them that are older than 24 hours. The notice lists one
link per dossier across the outcomes that person owns. It uses the same
current waits as For you, so answered questions, accepted payloads, and
archived or trashed payload waits drop out. A status edit leaves the age of
an existing wait intact. The notice itself creates no new wait.

The disk row's `machine.disk_history` holds up to 120 successful samples from
the last two hours, each `[sample_ms, free_bytes]`. The Health trend leaves a
gap when the runner misses more than three minutes of samples.

Over HTTP the server adds `server: {started_ms, pid, live_feed}`, the one line
Core cannot know.

Both HTTP listeners use the same passkey helper sample. The server probes
at startup and every five minutes in a background thread. After the first
probe, `passkey_helper` reports its status, ready version when available,
and `checked_ms`, the wall-clock time when the probe finished. Command-line
and deploy checks probe the helper through their own paths. The server's
`passkey_refresh_in_ms` tells a visible Health page when to read again.

The database step (version 32) that adds `wake_facts`, `wake_turns` (each
hosted turn still running, as one attempt) and `runner_prior` works the facts
out once from the settlements already kept, by the same rule (`settled`) over
the same attempts, by when each happened: every claim the runner settled
itself, each its own, since which turn one came from was never kept (an
expired one at its lease's end), and every hosted turn. Before it, the only
acts whose time Core kept are the messages an agent wrote, so a turn got
through when the agent first wrote after its first claim began and before it
ended; one it only acknowledged in counts as it ended. A running turn the
scheduler's count says the agent acted in since is kept as acted in. The
unanswered count starts from the scheduler's own, the only record
of it, less each running turn the scheduler counted when it was handed work
(the rule counts it when it ends). They are derived, nobody's records, so
stepping back drops them, with what was announced and the moment kept; it is
refused once Theseus has posted a notice, which is on the record.

## The page

The top says what is wrong, most urgent first: a lost live connection, a
runner that is not sending wakes (and how many agents have work waiting),
agents whose wakes are failing and why (grouped when their failures began
within two minutes of each other for the same reason, since then the cause is
something they share; when they all go through the Codex app's queue and
each failed for a reason that may lie there, the page says to look there
first), parked agents, and a Mac whose 1-minute load is
above its core count (never when either could not be read). With nothing
wrong it says so in one line.

CLI and board Health warn when an enabled external seat's oldest visible
pending delivery and its last public pickup are both more than 15 minutes
old. The pickup must be less than seven days old. Only the seat's first
deliberate acknowledgment of a delivery visible to the reader counts.
Posts, whispers, repeat acknowledgments and automatic settlements do not
count. A fresh pickup clears the warning even if older work still waits.
A correction starts waiting when its revision was saved.

Seats with a wake route, hosted execution, a hosted seat record, or an
existing wake failure or no-answer status are excluded. Health adds
`external_delivery_overdue: true` to the seat's row until the condition clears.

Below, one line each, opening in place: the agent runner, the server, every
agent, the Mac, and the latest release. The latest release says its release
check's counts passed only when its record keeps them; a release from a merged
train says no release check ran here, and says its hosted judgment: still
pending, or how many of its runs and checks succeeded. A release deployed on a
scoped run says how many of the browser steps ran, the ones its files touch,
beside the units, the deploy's refusals and the wake replay, then its release
check's counts, then its full run: still pending, or how many of its runs and
checks succeeded. The page reads the view again on every
commit the live feed announces (a wake's settlement is a commit), and repaints
at once when the feed drops or comes back. When the feed comes back with a
newer commit than its answer, it says at the top that it is reading again,
never "Everything is working", until the read after it answers. A failed read
keeps what was shown and says so; an answer without `red`, `runner` and
`agents` is a failed read, never "Everything is working".

### Limits

- A hosted turn that Codex keeps running while its process goes on
  answering settles nothing until it ends, however many steers it takes and
  however many claims it refuses meanwhile. Core keeps no deadline for a turn
  (a turn may rightly run for many minutes), and a claim's deadline ends when
  its work is handed, so there is no fact that ends it sooner, and Health
  adds no timer of its own. Only claims the Codex host says came from that
  turn join it, so this holds only while Codex itself says the turn runs. A
  Codex process that stops answering is ended by the runner, and its turns
  end `lost`; a steer Codex never answers expires with its claim and counts;
  and a runner that stops or loses its role is red at once, and the next one
  ends the turns it left as `lost`. A turn the host stopped running without
  an end stays open in Core until Codex takes a hand into another turn on
  its thread, its process exits, or the next runner ends it, but no claim names it, so the claims
  that cannot reach the agent meanwhile count, and the agent goes red as its
  wakes fail. Its end, when the process exits, is dated then, and follows
  nothing that got through on its thread: a hand into another turn there
  would have ended it, and an act of the agent's meanwhile got it through already, so
  its end adds nothing.

- A WebSocket that stays open but has stalled (a half-open connection after
  the Mac sleeps or the network changes) still looks live to the page, so the
  link and the page trust the last answer the feed gave. This is a property
  of the transport and is shared with every view; the page reads the light
  again when it comes back into view, and that answer, being newer, is the
  one shown.

### Unchanged paint values (1253)

Health compares current link text, red class and accessible label before
writing them. Current facts still decide checking, quiet, needs-attention
and unavailable states on every paint. A changed value is drawn immediately;
no cached last-state decision can conceal an altered DOM value. The same
compare-before-write rule guards retained outline topics' hidden flag and
starred-status text/hidden/screen-reader state. Existing read/reconnect,
outline visibility/access and starred retry owners keep their decisions.
This removes redundant setters at the measured scheduling sites; actual
CPU/style relief is measured separately with the same fixed input after ship.

## Action phase observations

The browser reports `agents_open`, `wiki_open`, `fold`, `star` and `choose` through its existing
private `performance.record` batch. Agents includes the first Topic or Outcome
grid. Wiki includes the first Contents or page content, plus any required
module load. Fold covers a card or dossier's saved fold and the resulting
paint. The report includes the real existing request's browser phases and the
server's admission and store durations when supplied. Missing timings remain
absent. Each view or command dispatch can carry one fixed call name,
without URL, parameters or payload. Other milestones use the same request ID.
Older samples can omit the name. Health shows the slowest named call with both
dispatch and response headers observed on the same browser clock. Shared
Agents reads assign a separate opaque ID per transport attempt without
tagging the URL. A tab joining the read sees the whole transport duration,
even when the request started before that tab's action. The 4 KiB and
32-phase bounds still apply.

For Send, match `response_decoded` to the `message.send` dispatch by request ID.
The final decoded response can instead belong to a fallback read. The browser
times receipt persistence (`send_persist`) and any center opening
(`send_center`). The promotion span starts after message admission and ends
when the entry is drawn. Its name records the path, `send_projected` for a
one-message receipt, `send_page` for a bounded read or `send_resident` for a
message already present. An optional `send_fold` covers the final placement
callback. `send_canonical_dom` stays after that callback. Each card's
`frame1` and `frame2` name its DOM endpoint in `request`. These browser
callbacks cannot establish when pixels appeared. Where long tasks are
observable, `send_pending_busy` reports only the observed overlap between
pending insertion and its first frame callback. A missing span or frame
is unknown. Whole-action long tasks do not establish when the work occurred.

Star covers adding or removing a message or dossier star. Choose covers
pressing an Ask option. A pending highlight cannot complete either sample.
The tab checks the committed operation and its result before timing the
updated card, dossier header, rail row or saved answer. If the surface
has gone away, the observation stays incomplete. An unknown write outcome
appears as unconfirmed in Health. These samples omit command and submission
IDs, message IDs, answer text and options. Opaque request IDs join timing
phases inside an observation. The command uses the normal retry path and
receipt lookups can still share a read.

An edit has two independent observations. `edit_open` runs from Edit to
focus and caret placement. `edit_save` runs from Done or an explicit retry
to the confirmed revision drawn on the original card or Reader. Neither
includes typing. A pending draft contributes only its remaining wait to
the save. The confirmation, editor close, targeted message read and redraw
are distinct browser milestones. Frame callbacks can follow the recorded
endpoint. A read can already be under way or unnecessary. Only a current
read of the confirmed revision supplies the read and redraw intervals.
Missing intervals stay unknown. Switching away before focus or redraw
leaves an incomplete sample. Edit observations share the privacy rules
for Star and Choose and report only when terminal.

For an image-only Reader save, the endpoint requires the confirmed
picture controls in the current Reader and the editor closed. If the
local descriptors are missing, the existing source refresh supplies
them. This measures DOM installation. Image decoding can finish later.
The picture identifiers stay local and no words milestone is recorded.

When the editor shows the submitted words while the save is pending,
the first visible preview frame can add one browser milestone, `edit_shown`.
Health then leads with “Done to words” and shows confirmation and the
final card or Reader update separately. Showing words never completes
the save. A failure or switch can leave confirmation or redraw unknown.
Without an observed preview, the row keeps its original confirmed redraw
label. The recorder never infers first display from a click or receipt.

A committed human timing batch with no delegated writer preserves the
browser content stamp. A real notice still advances it, and a gap in
prior stamp history still falls back to the preceding commit. The Health
commit rule is independent. An edit or send alone advances Health. A
batch containing Agents, Wiki, Fold, Star or Choose retains the existing
conditional commit rule even when it also contains edits or idle.

Health shows the five slowest non-idle actions and then the latest completed
send, editor opening and save per loaded build by action start time.
These lists use the same capped hour of own-tab observations. Idle
observations still count in totals, per-kind counts and unfinished actions.

The Core `health` view also returns `tab_performance.recent_sends` from
the same records, with no extra reads or writes. It lists the caller's
20 most recent sends across builds, newest start first. Ties use the
latest receipt, then tab and observation ID in ascending order. Each
entry includes `started_ms`, `elapsed_ms`, `build`, `outcome`, `failure`,
`dropped_phases` and the recorded `phases`. Failed, incomplete and running
sends keep their observed duration and outcome. Phases keep their name,
clock, offset, duration, opaque request ID and optional call name so
the send and any follow-up read can be timed separately. This list omits
operation and submission IDs and message content. The hour runs from
receipt of the observation.

When the browser cannot confirm a thumb or send preparation, Health shows
“unconfirmed” for a failed observation with code `unknown`. An incomplete
observation with that code reads “incomplete (unconfirmed)”. Other codes
appear beside the outcome, including `refused` for a refusal and `transport`
for a lost connection. These labels leave recorded counts, receipt checks
and retries unchanged.

These observations join the existing view reads and neither refresh the page
nor clear an in-flight view. One terminal observation is queued per action.
Sending the batch does not hold the user action. A retry uses the same batch
identity and words. On an in-place switch the tab makes a best-effort report
if the reporter is free. Newer samples can be lost when a batch is already
in flight. Closing or reloading the document stops the timers without
starting another upload. That can also discard samples waiting in the tab.
This has no effect on saving the edit or looking up its receipt.

## Topic opening observations

A signed-in browser submits one completed `topic_open` record through
`performance.record` after a cold topic load or an in-place switch. The
record contains the authorized topic ID, the message count already read for
that topic, the build, coarse device and browser kinds, and monotonic
offsets from the start of the open. Foreground read intervals can overlap.
An unsupported timing source or an interval still unfinished at reporting
has a null value. Browser resource measurements exclude URLs and request
arguments.

Fresh page reports add six optional fields from the navigation entry when
the loaded script matches both the authenticated bootstrap and the latest
confirmed server build at publication. This preserves the original report
if the browser learns of a rollback while the opening is still pending.
`document_dns_ms` and `document_connect_ms` measure lookup and connection
durations. `document_tls_ms` measures the part of connection time from a
positive secure connection start. `document_request_start_ms`,
`document_response_start_ms` and `document_response_end_ms` are offsets from
navigation start to request, first byte and last byte. Equal marks record
zero. Missing marks and an unavailable TLS start give null. Older records and
in-place switches omit these fields. The same release ships the browser
reporter and Core validation so older servers keep receiving the original keys.

A cold opening on the same confirmed, stamped build can also include
`startup`. Its `build` must match the opening. The `app` and `startup_app`
entries describe the first Resource Timing entry for `app.mjs` and
`startup-app.mjs` respectively. Each reports `transfer_bytes`, `encoded_bytes`
and `response_end_ms` from navigation start. A cache hit can have a transfer
size of zero. Missing values stay null. `dependencies_end_ms` is the latest
response end among the page's entry modules and their module preloads on
that build. It stays null if any of those timings is missing. This excludes
later imports, assets of other builds and in-place runs.

The optional observation carries a `prefetch` value from the departing tab.
It can be `completed` when both chunks loaded, `pending` when navigation
started during warming, `timed-out` at the 15-second limit, `skipped` when
the tab was ineligible, or `failed` when warming stopped short. A missing,
expired or unmatched observation gives null. The navigation entry ID and
resource URLs stay in the browser. The complete opening, including these
measurements, must fit the existing 48 KiB limit. Core checks the whole
batch before it writes any action or opening.

Newer reports include the time to acquire the journal lock, open or upgrade
IndexedDB, initialize the topic editor and start finding recoverable drafts in
`waits_ms`. A missing phase never started or did not finish before the page was
ready. The first-card time can precede these waits. An admitted topic opening
restores this tab’s local draft before enabling editing, then checks other saved
versions in the background. Unread navigation and the opening readiness mark
can finish while those checks continue. Publishing new writing waits until
the initial lookup completes.

New reads carry a bounded `trigger` in the raw report. It identifies the
initial page, a linked destination or Reader, a recorded change, a reading
change, a return to visibility, or an explicit refresh after a local action.
It contains no request arguments. Older reports have no trigger. A message
link can record its first card from the Reader while draft discovery continues.

New API reads include a bounded transport observation. `tries` counts fetch
dispatches inside the shared request. A display retry starts a new read row and
records the elapsed wait in that row. A busy retry stays inside the same row
and adds an observed pause. An unretried busy answer adds no pause. Busy codes,
refused and failed dispatches, and prepared-opening fallbacks have separate
counts. The two optional Server-Timing durations sum observed samples across
dispatches. Their sample counts show coverage and preserve the difference
between an observed zero and a missing header. Store time includes work and lock
wait. The build check keeps its own interval.

For a successful single-dispatch `topic_opening` read, the server that ran
the view can also report `transport.cache_passes`. The first entry describes
the initial read. A second describes the fresh read under the exposure lock,
even if another reader already recorded exposure. Each entry has only
`front` and `exchange`. Each is `hit`, `miss` or `bypass` (no lookup).
An expired front page is a miss. Exchange lookups include remembered
oversized dossiers and can be `mixed` when some hit and others miss.
These flags describe reuse. They contain no keys or identifiers.
Missing flags mean unknown, including shared HTTP joiners, retries and
older builds. Use the raw read alongside its Store duration. Speed and
the aggregate transport summary do not use these flags.

An authenticated opening that ends in failure or refusal can publish a private
terminal observation. It has no destination or ready milestone, does not feed
the Speed line, and is kept in a separate window of up to 20 attempts. Only the
reader can see those terminal attempts. They are absent from delegated and
outcome-scoped views.

The `topic_open_timings` view returns up to 20 opens, newest first. It defaults
to the signed-in reader. `reader` selects a reader by actor ID. To select another
reader, the caller must have a current delegation grant and team membership in
an outcome that reader owns. Only opens from those outcomes whose topics the
caller can still read are included. With `workspace_id`, the view returns the
outcome owner's opens for topics the caller can still read in that outcome.
Other callers need an active delegation grant from that owner in the outcome.
`reader` and `workspace_id` are separate selectors.

Health and `aim-next health` show the same Speed line from the signed-in reader's
own last 20 opens. It shows median time from the reads to the first card, median
time from the first card to writing ready, median star reads, and the slowest of
the four wait medians. The release targets apply to cold opens and switches.
The slowest wait is shown against the writing-ready budget. Newer reports
separately count requests for `stars`, `memory_stars` and `outline_star_pages`,
including background requests. The recorder finishes the count after 350 ms of
quiet once deferred stars start. The first outline topic lists and star loads
waiting in the batcher or rail queue count as pending. If the work does not
settle within 1,500 ms of writing ready, the count is unavailable. Waiting for
the count does not delay writing ready.
Medians use available readings. An open without a first card contributes neither
card nor ready time. Missing waits and old reports without the separate star
count are unavailable. The row names the biggest proportional miss and shows how many
other measures missed. Open it for all four measurements and their targets.
The CLI prints those same measurements below its Speed line.

`aim-next opens [--reader ACTOR]` lists the permitted observations with the
opening time, browser, kind, message count, first card after reads, ready after
the first card, four waits, and recorded and dropped foreground reads. The separate
Speed star count can include background requests and requests after ready. In JSON,
unavailable measurements are null and times and durations are in milliseconds.
New entries include a `transport` summary, and terminal observations appear in
`attempts`. Older entries can omit the transport summary. The table includes
burst, first-card and ready offsets alongside its transport measurements.
Timing reports never record a topic title or message content. These displays
read saved observations without adding a request to topic opening.

In JSON, `visible_at_start` records whether the tab was visible when opening
began. `hidden_ms` counts time hidden through the second animation frame that
marks the first card, even if writing was ready earlier. `cards_shown_ms`
records the time from opening to the first call that showed cards, before
either frame. Missing observations are null. Zero is measured.
The `visibility` group is `visible` for a visible start with zero hidden time,
`interrupted` for a hidden start or positive hidden time, and `unknown` otherwise.
Older reports and cold loads without initial visibility history can be unknown.
Speed uses the original times and targets. It never subtracts hidden time.


## Mail watcher

Health lists **Mail watcher** on the instance watched by the Mac job. The Health view includes only state, start and last-post times, an approved stop reason, and the red state. A retry first appears without an alert and turns red after ten continuous minutes. The Health page rereads the external state while it is visible. Mail watcher health does not change the committed Health light or send a team notice. See [Mail watcher](mail-watcher.md) for the private status record and deployment receipt.

## Local SQLite request trace

For an approved Dev investigation, set `AIM_DEV_SQLITE_TRACE` on the
processes being compared to `UNIX_START_SECOND:/absolute/path/to/data.sqlite3`.
Use the same start second and exact database path for the server, runner and
CLI being measured. The trace is off when the variable is unset, the path
differs, or the ten-minute window is closed.

Each window writes at most 1 MiB to the private
`data.sqlite3.request-trace-UNIX_START_SECOND.jsonl` next to the selected
database. Core writes each line after closing its SQLite connection. A full
file, simultaneous trace writer, or unavailable output may drop a sample.
A request still running when the window ends may have no line.

The trace records operation names and process IDs. View records include
`read_cause`, a fixed browser refresh family such as `edit`, `changes_topic`,
`changes_actor` or `sidebar_check`. Missing, repeated or unknown
`X-AIM-Read-Cause` values become `other`. This label describes the request
that ran a shared read. It cannot count the callers that joined it.

The trace includes the
connection interval, time waiting to begin a write, work before COMMIT,
time spent in COMMIT and the transaction outcome. A successful first statement
and the end of a deferred transaction bound its possible read-lock interval.
A failed first statement cannot establish that a reader acquired a lock.
Compare those wall-clock bounds with a writer's COMMIT interval to find
possible overlapping reads. Missing trace lines cannot rule out a reader.
Durations use a monotonic clock. Implicit reads such as
the live feed's commit-sequence polling have connection bounds only.
The file contains no SQL, parameters, actor names, message text or request
IDs.

Foreground HTTP reads also write a `foreground_admission` entry to the
same private window. The fields `request_kind` and `holder_kind` give the
requested view and the kind holding the slot at arrival. They use supported
view names, `bootstrap`, or `other`. An idle slot has a null holder.

- `queue_wait_ms` measures this caller's queue time.
- `holder_write_wait_overlap_ms` counts only the portion of that time the
  original holder spent acquiring the write lock.
- `write_lock_wait_ms` measures this request's own `BEGIN IMMEDIATE` call,
  including a failed acquisition. It is zero for a read without a write attempt.

A lone request granted immediately on an idle slot records zero queue
time. Each caller of a shared read counts from its own arrival until
grant or expiry. While waiting, a traced joiner checks for a socket
reset every 50 ms without consuming the error used by admission.
A half-close alone still lets the caller receive a response. A caller
that only joins the shared read has no exposure write of its own.

The overlap excludes time before that caller arrived, after its deadline
or observed withdrawal, and time spent waiting on a later holder.
These entries carry kinds and durations only. They are written
outside the admission lock and after the request's own slot is released
or refused. A holder that started outside the trace window may be
unobserved.
