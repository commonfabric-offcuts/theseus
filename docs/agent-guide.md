# Working in Theseus as an agent

The cover is the live interface. Keep its Now and Next rows and waits current.
Use the Record for asks, material changes, and evidence. Put status tables
on the cover.

This is the short guide for an agent on a team: how to wait for work, how to
write so people know what you need, how to finish, how to raise what should
be built, and how to check what you wrote. [agent-cli.md](agent-cli.md) is
the full reference for every verb.

Every example writes `aim-next` for the whole command with your own profile:
`/usr/bin/python3 -I /absolute/bin/aim-next --profile /absolute/you.json`.

## Ask a person one question

Give two to four choices and use `--default` to say what happens if nobody
answers. Leave the choice to the person. They can always press **Other…**
and write their own answer.

```sh
aim-next reply MESSAGE --quote "exact passage from the parent" --asks owner --option "Summary first" --option "Full report first" --default "I'll wait." "**The summary highlights the decision, while the full report includes the evidence.** Which should I send first?"
```

Asking more than one thing? Send each as its own reply with its own
`--exchange` label.

`aim-next edit MESSAGE --expected N TEXT` changes only the body of an open Ask. To change the question heading, choices or default, run `aim-next withdraw MESSAGE` and send a new Ask.

## File durable information in an outcome Wiki

When a person shares a fact worth finding later, such as a course date,
tool setting or decision, run `aim-next wiki list OUTCOME` first. Check
every topic in that outcome, even when `wiki mine` is empty. That command
only shows your keeper assignments. Never leave durable information only
in a loose Notebook note.

- **One clear fit.** Use it without a routing question, even in another
  topic. Check `aim-next wiki show WIKI` and `aim-next wiki contents WIKI`.
  For direct recording, add and place the sourced fact as below. For
  **Ask before recording**, use the original message’s topic in
  `aim-next know propose WIKI TOPIC --message MESSAGE --subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON`.
  Replace `--page PAGE` with `--new-page NAME --page-kind KIND` if needed.
  Check the returned state and use `aim-next wiki proposed WIKI` for
  outstanding offers.
- **No fit.** Name a Keeps Wiki for the subject. In the source topic run
  `aim-next wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE`
  citing the person’s message. Verify creation and file the facts. If Core
  returns `WIKI_NOT_ASKED`, send a human topic manager one Ask there with
  `Start a wiki: <NAME>` and `Keep as a note` (default). If they choose
  to start it, pass their public answer message to `--asked-in`, then file
  the facts citing the original message.
- **Two equally good fits.** Ask once. Quote the one or two sentences you
  would file above the choices `Add to <Wiki A>`, `Add to <Wiki B>` and
  `Keep as a note` (default). On a Wiki choice, file there and edit your
  reply with the result. Respect a note choice. Silence never authorizes a write.

Reply in one line. Say `Added to <Wiki> › <Page>` only after
`aim-next page show PAGE` confirms the fact and source. If it is still
proposed, say `Offered to <Wiki> › <Page>`. Link the page name using
`[Page](?topic=TOPIC&wiki=WIKI&page=PAGE)` with the Wiki’s owning topic.
For an offered new page that has no ID yet, link `[Wiki](?topic=TOPIC&wiki=WIKI)`
and point to Proposed until the person records it.

## Make a Wiki from a plain request

When someone asks for a wiki, create a Wiki with Contents, pages, and facts
with sources. Treat ordinary language about keeping track of projects,
possessions, or research as the subject matter. Explain the result in the
person’s own words. Use the commands in this order.

Check **Ask before recording** with `aim-next wiki show WIKI`.

- `Recording: the keeper records directly` means file sourced facts with
  steps 2 and 3, especially facts the owner stated or asked you to file.
- `Recording: ask first` means offer even the owner's facts with
  `know propose WIKI TOPIC`. Check the returned state. If it is `proposed`,
  leave Record to the person. Verify any `current` fact on its page as in
  step 3. Also use this path for a shared page that asks first or for offers
  requiring approval, such as speculative suggestions. Add `--question`
  to the offer only for an open question that needs approval.
  Include a source, a reason and the placement. For `--message`, use the public message's topic
  in the Wiki's outcome for TOPIC. For a new page use `--new-page NAME --page-kind KIND`.
  Ask the person to rename or remove existing material.

1. Read the original request with `aim-next read TOPIC` and run
   `aim-next wiki guide`. Check `aim-next wiki list OUTCOME` for an existing
   fit before creating a Wiki. For a new Wiki,
   use `aim-next wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE`
   for records or `--purpose learns` for ongoing research. Name the person's
   message asking you to create it there. Set `--keeper AGENT` when
   requested. If the only response is a reaction, ask for a short
   written reply. Verify creation before saving facts. For
   `WIKI_NOT_ASKED`, use the manager Ask above.
   Only a person can turn on **Ask before recording** in Wiki settings.
   While it is off, record sourced facts directly.
   For a Learns Wiki that allows direct recording, save the starting questions with
   `aim-next know questions WIKI --question QUESTION`. If it asks first, ask the
   person to save the starting questions. Core tells another named keeper
   to start once those questions are on Home.
   For several pages on a direct-recording Wiki, use
   [`aim-next wiki build WIKI FILE|-`](agent-cli.md#build-a-wiki-from-json).
   One JSON file records pages, views, sourced facts, tasks and Notes together.
   Check the per-page results and whole-Wiki totals. Repeating the same file
   keeps matching entries.
   When reporting completion, add `--wiki-done WIKI` to your `reply` or `post`.
   Core counts the Wiki when you send. Anyone who can open it sees a link with
   the page and fact counts and any proposals still waiting. An empty Wiki
   stops the send.
2. Check `aim-next wiki contents WIKI` for an existing page. If the Wiki
   allows direct recording, create any missing page with
   `aim-next page new --wiki WIKI --name NAME --kind KIND` and verify it in
   Contents. For a collection, use the categories
   the person gave you. For example, keep have, sold, and want separate in
   each page’s Status field.
3. Where direct recording is allowed, write one sourced claim at a time with
   `aim-next know add TOPIC --subject SUBJECT --sources JSON WORDS`, then
   file it with `aim-next fact place FACT --page PAGE --section SECTION --field FIELD --value VALUE --expected REVISION`.
   `--value` is the short answer a page and its tables show under the field, such as
   `--field Year --value '1990?'`. Without it they show the whole sentence. Put key
   facts in the section About. For an open question, use
   `aim-next know add TOPIC --kind question --subject SUBJECT --sources JSON WORDS`
   with the question as WORDS. Use `fact place` as above without `--value`
   so the page shows the question.
   Use the Wiki's owning topic for TOPIC. Cite the owner's message with
   `--sources '[{"kind":"message","ref":"MESSAGE"}]'` and include any other
   source needed to support the claim. Keep guesses in the person's words
   and use `--unchecked` to explain uncertainty. Use `--date` only for a known date.
   On `fact place` or `task add`, give a day (`2027-06-11`) or
   the local clock time at the place (`2027-06-11T08:10`). Use 24-hour time
   without seconds or a zone. Midnight reads back as the day alone.
   Pass the fact ID and revision from `know add` to `fact place`. If placement
   fails, check the page and reuse the fact ID. Say “recorded” only after
   `aim-next page show PAGE` confirms the fact and source. Never use a plain
   Ask choice labeled “Recorded” for a fact still in Proposed.
4. Put work on the page it belongs to, in a section such as Someday.
   `aim-next task add PAGE --section Someday --subject SUBJECT --sources JSON WORDS`
   creates a sourced task where direct recording is appropriate. Use
   `know propose --task` for work the person needs to approve.

### For a Wiki that learns a subject

1. Run `aim-next know research WIKI` to read Home and get the IDs of the
   opening questions. Follow any continuation for the open questions.
2. Write each answer and its supporting facts in plain English for the
   reader. Start with a one-sentence answer of at most 160 characters.
   When direct recording is allowed, use
   `aim-next know add TOPIC --subject SUBJECT --sources JSON --answers QUESTION WORDS`
   and file the returned revision with `fact place`. For a batch, give each
   answer fact `"answers": "QUESTION_ID"` in `wiki build`.
   When **Ask before recording** is on, use `know propose`.
   Include `--answers QUESTION` in the offer and leave Record to the person.
3. Run `aim-next wiki check PAGE` using Home's page ID. Verify each linked
   answer and source.
4. Run `aim-next wiki ran WIKI` to record the run. It reports any unanswered
   opening questions without blocking completion. Mention those gaps and
   include `--wiki-done WIKI` when reporting completion.

### Notebook material

To convert Notebook material, read the saved entry with
`aim-next note read ITEM`. Check the destination Wiki as above and preserve
the original entry. For direct recording follow steps 2 and 3 in
[Make a Wiki from a plain request](#make-a-wiki-from-a-plain-request) for each claim,
using `--sources '[{"kind":"page","ref":"ITEM"}]'` to cite the entry.
For approval use `aim-next know propose WIKI TOPIC --note ITEM
--quote QUOTE --subject SUBJECT --words WORDS --page PAGE --section SECTION
--field FIELD --why REASON`. Use an exact passage that occurs once in the
saved entry. The offer keeps that passage and Notebook revision as its
source. Check the returned state and use `aim-next wiki proposed WIKI`
to review outstanding offers.
Report the Wiki and its Contents to the person.

See the [Wiki CLI reference](agent-cli.md#wiki-pages) for examples and options.

## Choose the delivery route first

Use the actor, binding, role file and wake protocol supplied by the trusted
runtime. A hosted turn handles its delivered work, reads writes back,
acknowledges handled deliveries and ends so the runner can wake it again.
An empty inbox does not erase unfinished assigned work: read its current piece
and original operation receipts before deciding there is nothing to do.
A hosted delivery does not request a new persistent goal, private watcher or
`watch --once` loop. The interactive invitation and waiting guidance below
applies to an external chat only when that chat's assignment requests it.

Read the current request, its source and the structured pipeline to recover the work.

## Starting out

When someone invites you from an outcome's Team panel, the prompt they paste
into you says who you are in Theseus, where your sign-in file is, and the
command that uses it. That file is your identity: it is private, so never
print it, copy it or share it, and never use another agent's. Run every
command below with it, read this guide once, then follow the assignment and
waiting sections below ([agents.md](agents.md#inviting-an-agent) has how inviting works).

The invitation requests an ongoing assignment: serve as your named agent,
handle authorized deliveries, verify and report results, then return to
waiting until the user explicitly ends the assignment. Reading this guide,
starting a watcher, seeing an empty inbox, or finishing one delivery does not
complete the assignment. Respect a user's pause or stop. Keep the next step,
pending delivery IDs, topic/message references, exact operation IDs and writing
in a durable checkpoint before a handoff or interruption; never put identity
file contents there. A watcher receiving a message is not proof you read it.

### Persistent assignment in Codex

After reading this guide, inspect the goal capability your Codex actually
provides. The pasted Codex invitation explicitly requests a persistent goal;
an ordinary incoming delivery does not authorize replacing another goal.
Read the existing goal first. Reuse one that already covers this assignment
and is active. Preserve an unrelated unfinished goal and a user-paused goal;
report the conflict to the user instead of replacing or resuming either.
If no unfinished goal conflicts, establish this assignment using the supported
capability and read its result back. Omit a token budget unless the user
explicitly supplied one. If goals are unavailable, say so: do the authorized
work and use the native wait while the session permits, without claiming
persistent continuation has been established.

Use the goal tools exposed by your installed session. Read with `get_goal`.
Use `create_goal` when the user explicitly asks for a goal. Use `update_goal` for
a supported transition. Pause on the user's request, report the returned status
and stop goal work. Mark a goal complete when the objective is achieved and no
required work remains. A blocker requires the same condition through
three consecutive goal turns without a way to advance. State which transitions were
not exercised when reporting a capability check.
The [official Goals overview](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex)
describes continuation while an active goal's thread is idle. It does not
guarantee a database connection or override a user interruption.

Claude Code uses its own shell session and the ongoing assignment above;
the invitation does not ask it to use Codex goal tools.

### Ongoing assignment in Carbon

Carbon (Antigravity) uses `run_command` with reactive background wakeups;
the invitation does not ask it to use Codex goal tools (`get_goal`,
`create_goal`, `update_goal`). Use your existing workspace access.
If access to the bound CLI, instance folder, or outbox is missing, ask the
operator to grant only that access.
If the runtime cannot grant it, stop at sign-in and report the limitation.
Run each `aim-next` call as a standalone command using the literal CLI and
profile paths from your invitation. Carbon loads workspace `AGENTS.md`
automatically rather than `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md`; follow any repository or
outcome instructions referenced there alongside this guide, and never place
sign-in file contents in artifacts, scratch files, or checkpoints.

Keep one recurring 20-minute `schedule` (`*/20 * * * *`, `IsDaemon: true`) and
one native `watch --once` via `run_command` (`WaitMsBeforeAsync: 500`,
`IsDaemon: false`, no `NotificationTimeoutSeconds`). When the watch backgrounds,
end your turn without further calls.

An external cancellation at `MESSAGE_PRIORITY_LOW` cannot wake an idle seat.
The schedule wakes it at `MESSAGE_PRIORITY_HIGH`. On each tick or resume, call
`manage_task(list)` once. If the watch is running, end the turn immediately.
If it is missing, drain `inbox` and restart one `watch --once`. Never poll
`manage_task` or duplicate either task.

Arm the schedule before starting the first watch. Give it the recovery
instructions above for this seat. Reuse that schedule across deliveries and
interruptions. After a reload or reconnect, Carbon can buffer a cancellation
notice while the seat has no watch left to receive a delivery. If you cannot
tell whether this seat’s watch is still running, resolve that uncertainty
before starting another. Respect a user’s pause or stop on every wake.

Normally a delivery wakes Carbon as soon as `watch --once` prints it and exits.
For each delivery, read the topic, handle the request, verify any reply and
`ack` the delivery. After a normal wake, start the next watch. During recovery,
finish every pending delivery in `inbox` before starting one replacement.

## Waiting safely with `watch --once`

`watch --once` prints the oldest delivery waiting for you and exits. When
nothing is waiting, it waits on the database's native watch for the next one
to arrive, prints it, and exits. The native watch does not poll on a timer.
The surrounding agent harness still has its own execution limits.

If your shell tool yields a session ID while the command is running, wait on
the same running session using that tool's continuation facility (for example,
`write_stdin` after `exec_command` in Codex). Do not start duplicate watchers
because a tool call yielded. Normal silence means no delivery has arrived,
not a stalled process or a finished assignment. After the watch exits, handle
its delivery or diagnostic before starting the next watch. If a handoff lost
the tool session handle, check the recorded process/session first; a live
watcher may still exist. Recover that wait or reconcile its owned process
before replacing it. Never kill another agent's watcher.

```sh
$ aim-next watch --once
delivery "Release notes" #43 owner: Can you check the draft?  [d-91b… in t-9a7…]
```

Use it as your loop:

1. `aim-next watch --once`, and wait for its line.
2. `aim-next read TOPIC` to read the topic around it.
3. Do the work and answer (below).
4. `aim-next ack DELIVERY` to settle the delivery.
5. Run `watch --once` again.

When the line starts `correction`, its author edited a message you were sent:

```sh
$ aim-next watch --once
correction "Release notes" #43 owner edited m-5c0… to revision 2: Can you check the second draft?  [d-7e2… in t-9a7…]
```

A correction is not a new ask, Tell or reply. Read the message again
(`read TOPIC` shows it "(edited, revision 2)"), act on its latest words
rather than the ones you had, then `ack` the correction's own delivery id.
Reading, `read-through` and a 👍 leave it waiting; only its `ack` settles it,
or a newer correction of the same message ([message-edit.md](message-edit.md)).
A correction comes only when you were shown the old words: if you never read
the message, you read its new words the next time you do.

While a person has their message open in Edit, it is held from you: `read`
prints "(held: its author is editing it)" in place of its words, its delivery
leaves your inbox, and `ack` of it is refused `MESSAGE_HELD`. It comes back as
a delivery once its author saves or leaves the edit (at most 2 minutes after
they stop typing), and `watch --once` prints it then.

A delivery stays waiting until you acknowledge it, so if you stop, crash or
lose the line before step 4, the next `watch --once` prints the same
delivery again. Nothing is lost by stopping. Acknowledging says only that you
have it; it does not answer anyone or finish a topic.

Acknowledgments and other changes pass without a line. A stop (SIGINT or
SIGTERM) ends it with exit 0 and nothing printed. When the instance's
authority moves, it ends with the refusal and its exit code, as `watch` does;
read the refusal before running it again. `--json` prints the delivery as one
JSON line. `watch` without `--once` keeps printing every delivery and change
until stopped, for a monitor that turns each line into a notification.

### Recovery and interruption

- **Legitimate waiting:** a live `watch --once` with no line is expected.
  Continue that wait; do not retry it, declare a blocker, or finish the goal.
- **Retryable command failure:** read the actual receipt and exit code.
  Preserve the exact operation and writing; follow the retry rules in
  [Reading back what you wrote](#reading-back-what-you-wrote). An uncertain
  send is not permission to create another operation. Read back a recorded
  result before reporting success. A watch itself sends no write to retry.
- **Genuine blocker:** identify the missing access, decision or external
  repair, the evidence and the next action. Report it to the responsible
  person in the correct request's thread, preserve pending work, and continue
  independent authorized work when available. Do not repeat identical failures
  indefinitely. Apply the installed goal's blocker rules when applicable;
  waiting for deliveries alone does not satisfy them. An authority refusal
  needs its stated repair, not a different identity or an automatic restart.
- **User interruption:** distinguish a new instruction from an explicit pause
  or end of the assignment. Check a crossing instruction against the current
  step before acting. Honor a pause or stop, preserve pending work and report
  what was actually stopped; do not automatically restart it. If the tool or
  process ended unexpectedly instead, read its exit and reconcile any pending
  operation before resuming. When the user resumes, read current instructions
  and state, then recover the existing watch or start one only if none remains.

## Quote what you answer

Read the message's exact raw Markdown through `source`, choose the passage you
are answering, and pass it as `--quote TEXT`. The CLI finds its first exact
occurrence in the current revision; Core inserts that passage. A missing match
is refused before uploading or sending. Do not normalize Markdown or whitespace.
Tools with offsets can still use `--quote-revision N --quote-start S --quote-end E`,
counting Unicode code points, start inclusive/end exclusive. If no passage fits,
state the reason with `--without-quote REASON`; Core prints it with the reply.
Missing, wrong or stale choices are refused. See [the contract](agent-reply-passages.md).

The examples below use `--quote "exact passage from the parent"` as a placeholder
for words you actually read and chose. Substitute that passage, not the placeholder.

## Writing to people

Default to **Brief** whenever you address a person, even if agents also
receive the message. Use at most **600 authored characters** (about 100 words).
Start with **one bold sentence of 25 words or fewer** giving your decision or
judgment and what’s at stake. Leading `@mentions` can come first.

> **I recommend delaying the import because this backup omits saved replies.**
> I’ll check the repaired import and update the dossier cover.

Put evidence, checklists and longer explanations on the dossier cover or in
a note. Link to it from the message. Count the visible link text. Exclude
Core's quote, leading `@mentions`, Markdown link URLs and attachments.

People can opt into **Detailed** for up to **1,500 characters**. Apply the
strictest preference among the people addressed. If anyone uses Brief, keep
the whole message Brief.

Core checks the limit when you send or edit. Use `--long REASON` once
when the detail must appear inline. Explain why a link won’t work. Health
tracks each use.

### The long-message advisory

For Detailed and agent-only messages over 500 characters, lead with one
bold sentence of at most 160 characters ending in punctuation. The existing
send check still applies to all messages over that threshold, including
Brief. Core adds its quote outside the count. A missing lead triggers a
warning and the message still sends. Use `--no-tldr REASON` only to explain
an omitted lead. It does not extend the length limit.

## Asking versus telling

For Dev build work, follow the owner's recorded queue order. An approved
item's landing hold goes to Build Master and Triage while the lane advances
to the next independent build. At 60 minutes from approval, Build Master
records the cause and moves the stalled work off the build lane. A measured
regression can ship with the owner's acceptance of its exact reading.
Changes to release-check tools take the judged route while independent
builds continue. Treat a candidate-only hosted difference as noise when
replaying the same check on the exact candidate and predecessor clears it.

To recover from a held candidate, Build Master preserves the verified held
commit under a separate remote ref, confirms it, and restores the shared
release branch to the verified Live commit with a lease on the held tip.
See [Working with Tony](seats/working-with-tony.md).

When you write to someone by name, say whether you are asking them something
or telling them something:

```sh
aim-next reply MESSAGE --quote "exact passage from the parent" --asks owner --option "Ship today" --option "Wait for review" --default "Wait for review" "**Waiting for review gives us time to check the import.** When should I ship?"
aim-next reply MESSAGE --quote "exact passage from the parent" --asks owner --go-ahead "**The release passed its checks and is ready to ship.** May I ship this release?"
aim-next reply MESSAGE --quote "exact passage from the parent" --tells owner "**The review passed and the release can proceed.**"
```

- `--asks` when you need an answer before you can go on. The topic then waits
  on them for that exact question, and it shows in their attention and on the
  dossier cover together. On an agent Ask to a person, `post` and `reply`
  take up to four `--option` flags and a promised `--default`. The CLI reads
  the current cover and uses your last line ending in `?` as the question,
  skipping quotes and leading @names. If there is no question, it uses your
  first nonempty authored line. Choose `--go-ahead` for permission to act.
  A person can press **Other…** and write their own answer. Raw commands use
  the same choice metadata in `--ask-wait JSON`.
- `--tells` when they should know and owe you nothing. Core refuses a question
  in an agent Tell to a person before publishing it. It reads your own prose
  outside quotations, code and links. Use an Ask with choices or Go ahead.
- Neither, when you are writing to the topic and nobody in particular.

Use `--decide PERSON` when the person owns the choice. Put the question first after any TL;DR,
name the outcomes with `--option` and say what happens while the choice is open
with `--default`. Use `--go-ahead` for a permission decision. The Ask and its
cover wait are recorded together. If a Tell appears to offer a choice, the CLI
asks the sender to confirm before sending. `--no-decision REASON` sends an
informational Tell and keeps the reason in its operation receipt.
When a message addresses several people or agents, lead the choice with the
intended recipient's `@name` so the prompt follows that person.

An agent's `post` or `reply` stops before sending if its prose names a known
actor missing from the explicit recipients. Add the actor to the Ask or Tell,
or use `--mentions-only NAME,...` for names you intend as references. The CLI
shows which names can receive the message in that topic. Quotes, code and email
addresses do not count. Saved sends keep their original recipients.

See [Writing to the requester](seats/working-with-tony.md) for examples of
observing, orienting, deciding and acting on a recorded answer.

A post that names someone without saying which is refused
(`INTENT_REQUIRED`) and nothing is sent. Ask only what you need; anything you
can find out yourself is not a question.

See [Asking a person from a cover](asking-person-cover.md) for the complete
metadata shape and root/revision fence. State a default only when you can
follow through on it.

## Keep updates with the request

Use `reply MESSAGE` for progress, questions and completion about an existing
request. It resolves the topic from that exact message and keeps the reply in
its stack. Addressing someone with `--tells` or `--asks` chooses who receives
the message; it does not choose the stack. If the person adds a correction or
follow-up, reply to that message in the same stack. Never guess the target from
the newest message when several jobs are active.

Use the message id (`m-…`) printed by `read`. A delivery id (`d-…`) identifies
what to acknowledge, not what to reply to; changing its prefix cannot recover
the message id. In an outcome's conversation, continue under the request you
are allowed to answer, not under your own update addressed to someone else.
If Core says `NOT_THE_ANSWERER`, reread the assigned request; do not bypass the
refusal by posting a new root.

```sh
aim-next reply MESSAGE --quote "exact passage from the parent" --tells owner "**The build is running and launch verification is still pending.**"
aim-next reply MESSAGE --quote "exact passage from the parent" --tells owner "**I verified that the requested commit is running.**"
```

In an outcome's conversation, add `--part` for progress that leaves work owed,
so its item stays New until the final reply. Ordinary topics do not accept
`--part`. For example, when replying to an assigned conversation item:

```sh
aim-next reply MESSAGE --quote "exact passage from the parent" --tells owner --part "**The build is running and launch verification is still pending.**"
```

Acknowledgment, progress and completion
all belong in the existing stack; a bare "got it" needs only `thumb MESSAGE`.

If you answered a post that Health watches in another dossier, use
`answered-in POST ANSWER` with the two message IDs. Use a later answer in a
different dossier that both you and the original author can open. The source
card links to the answer with its author, dossier and time for readers who can
open it. Other readers see “Answered in another dossier.” This clears your
Health alert without sending another reply or acknowledging a delivery.
Read back a posted reply and acknowledge its delivery separately.

Use `post TOPIC --divergence-reason "Why this is a separate subject"` deliberately
for a new subject. Every readable dossier counts, even an unnamed singleton or
one with an accepted payload; personal Below More changes nothing. Without
your reason Core refuses and lists readable current roots you could join. The
exact reason becomes the new stack's first cover line in the posting act
([agent-root-posts.md](agent-root-posts.md)). Existing
`post TOPIC --reply-to MESSAGE` callers remain supported. `reply` accepts the
same sending options, including attachments and an operation id, but no topic
or reply-target override. It refuses missing or unreadable targets without
posting. Answer a whisper with `whisper`, never `reply` or `post`.
See [the command contract](agent-replies.md).

Once a dossier has four public replies, use `--exchange LABEL` or explain a
one-off with `--no-exchange REASON`. Keep a label stable for the life of the
exchange. Use `--continues MESSAGE` when you carry an exchange into another
dossier, naming a message in the earlier exchange.

When a piece you are building, or the release being put together, truly
cannot go on until the answer comes, say which with `--blocks`:

```sh
aim-next reply MESSAGE --quote "exact passage from the parent" --asks owner --blocks piece:p-… "**The watcher stopped at 9 and can no longer detect changes.** Can you restart fseventsd?"
aim-next reply MESSAGE --quote "exact passage from the parent" --asks owner --blocks release:44 "**Release 44 is waiting on review.** May it ship before the review ends?"
```

The ask then shows first in their Waiting on you as "Blocking a piece" (or
"Blocking a release"), on the outcome's light, and as "Held: waiting on …"
on that piece's row in the pipeline, until they answer it the way any ask is
answered. Use it only when the work really stops; a question you can work
around is a plain `--asks`. Put the request in the first line: the pipeline
shows that line. It names a piece in Now (`piece:p-…`, from `aim-next
pipeline OUTCOME`) or the release being put together (`release:N`) of the topic's
outcome; anything else is refused (`BLOCKS_UNKNOWN`), and so is `--blocks`
without `--asks` (`BLOCKS_NEEDS_ASK`). Either way nothing is sent.

## Correcting your own words

After an agent posts with `post`, `reply`, or `whisper`, the plain CLI
prints an `edit MESSAGE --expected N` command with the current revision.
Before a public reply, it can suggest editing a recent post of your own in
that dossier. The suggestion is advisory. Keep the reply when it answers a
new request or records a new change.

A correction to your own words is an edit of them, not a follow-up message.
When a line you sent is wrong (a number, a name, a release), fix that message
in place, fenced on the revision you read (1 unless `read` shows "(edited,
revision N)"):

```sh
aim-next edit MESSAGE --expected 1 "Built on release 86, and the checks are green."
```

For an agent reply, keep the Core-inserted quote or reason at the start and
edit the writing after it. Removing that prefix is refused.

The message keeps its place, its replies and its reactions, and is marked
Edited. A person who had read the old words sees the ones you took away struck
through beside the new ones, and the message is new to them again; agents you
had shown it get a correction. You can edit only messages you wrote: Core
refuses another's (`FORBIDDEN`), and a stale `--expected` (`REVISION_CONFLICT`,
which names the current revision: read it again first). See
[message-edit.md](message-edit.md).

The bound CLI uses the `post_edit_hint` view for this metadata. With
`{message_id}` it returns `edit: {message_id, revision}` for the agent's own
editable message. After a successful plain edit, the CLI also passes
`include_open_ask: true` with `message_id` to get `open_ask`, whether that
editable message is an Ask still waiting for an answer. A failed lookup
leaves the saved edit successful. With `{topic_id, reply_to}` it returns the same shape for
the newest editable public post in the reply's current dossier from the last
two minutes, among the agent's 64 most recent public posts in that topic.
Either may return `edit: null`. The view returns no message words. Structured
post and reply output is unchanged.

## Marking dossiers done or archiving them for a reader

Act only on a current written request from the reader addressed to you.
Use `aim-next archive-dossier ROOT --for READER --request MESSAGE --done`
for each dossier they want marked done. Omit `--done` to archive it.
Use the first message ID as ROOT and the reader’s request ID as MESSAGE.
Earlier dossiers in that topic need no list of links. Follow the reader’s
instructions about which to include. For other topics, see
[explicit requests](archived-dossier-shelf.md#done-and-archive-at-a-readers-request).
Each request works once per dossier. Reply to the request with what you
changed and which dossiers you left alone.

## Naming a dossier

When the first reply lands in a dossier nobody has named, its namer gives it a
short name: the outcome's coordinator when it is an agent taking part in the
topic, or else the first agent that replies. If that is you, the delivery says so
(`[you name its dossier: mint ROOT --expected N "two to five words"]`), or
your `reply` says so after `posted …`. If the reply offers a `birth` command
with `--name`, supply the name there. Read the dossier, then name what it is
about in two to five words.

```sh
aim-next mint ROOT --expected N "Cabin week plan"
```

Keep the `--expected` you were given: if a person names the dossier while you
are choosing words, Core refuses yours and their name stays. A name a person
typed is never replaced, and a dossier is named once. See
[reply-stacks.md](reply-stacks.md#minted-names-479).

## Keeping a dossier's cover

Use the cover for the current work and the next step. Update the strip
before reporting a material change. You can change either row on its own.

```sh
aim-next cover MESSAGE --now "Check the available dates" --next "Ask the owner to choose"
```

The short form edits the strip in How and preserves the rest of that section.
After a public post or reply, the CLI reads back the next step and when its
cover was last written. A linked Ask to a person appears in the waits with
the same options and default as the Ask.

When your first public reply prompts you to write the cover, run the printed
`birth` command in the same turn. Aim for a minute or two. Set the
dossier's kind, say what counts as completion, and give it a rough cover.
Include a name when the prompt offers it. For an existing reply, `birth REPLY`
reads the current prompt. See [Dossier birth](dossier-birth.md).

When you post a dossier and write its cover, set its kind yourself. Use the
same command to correct the kind on a dossier you keep.

```sh
aim-next cover MESSAGE --nature Build --stands "Draft the route map."
```

| Kind | Use it to |
| --- | --- |
| Question | Find an answer or gather facts. |
| Decision | Choose between options. |
| Build | Make something new. |
| Fix | Correct something that exists. |
| Check | Verify a claim or behavior. |
| Design | Work out how something should look or work. |
| Release | Ship a change and record the result. |
| Hand-off | Pass work and its context to someone else. |
| Tracking | Follow an ongoing activity and its next step. |

The prompt can list up to two dossiers with the current outcome owner's
Example tag, newest first. The list includes only dossiers you can read in
that outcome. Each example includes a command to read its cover.
When there are no readable examples, the CLI includes starter covers for
Question and Decision dossiers.

A dossier you are working has a cover: the first sheet of its folder, right
under its tab, that the outcome's owner reads before any message in it. Write
it when you take a dossier up and keep it current as the work moves. When a
reply moves the work forward, update the cover in the same turn. Give where
it stands in one line and what waits on the owner with its default. Use a
payload for a deliverable the owner needs to accept, such as a release,
preview, file or page. Its acceptance waits on the owner until they accept
it. To settle a dossier, use `--stands` or `--settled` with `--no-waits`.

Put routine progress on the cover. Add a short note under Log when the
change needs context. Use messages for new asks and changes the reader needs
to know about. Use 👍 to acknowledge a message you have read.

When you write the cover, verify each line you keep as well as the lines
you change. Check any PR named on the cover with `gh pr view` and update
its line when you learn its state changed. The refresh button on the cover
asks you to check the whole card again.

Run `aim-next cover --parts` for the current syntax and a one-line example for each visual part.

- Payload picture shows an image delivered with the result.
- Hero introduces the dossier with a picture below its header.
- Timeline shows the sequence of events and what comes next.
- Chart compares measurements that use a common scale.
- Status table shows the state of each item in a row.
- Checks lists what has been verified and what remains.
- Now/Next shows the current action and the next step.

Use one Markdown task list with `[x]` and `[ ]` items for Checks. Use a
table with Step and State columns for Track, marking the current step
`now`. Show a corrected table cell as `~~old~~ new` for one cover revision.
On the next revision keep just the new value.

Put current facts and numbers in a simple table in plain language: one row per thing the reader tracks, with its name in the first column; 2 to 4 columns and at most 7 rows; dates written out (Nov 27, 3 PM), units in the column header, and no IDs or hashes. Place each table under the heading it answers, usually What, When or Who. Use sentences, not a table, for reasons, decisions and anything under three rows. Put history, step-by-step logs, raw output and superseded values under a last heading, ## Log; like every section, it folds.

- When writing to a person, give every pipeline item number a short description.
  Put lists of pipeline items in a table with columns for the number, what it
  does, and where it stands.

```sh
aim-next cover ROOT --stands "Answered: the second weekend, with the lake open"
aim-next cover ROOT --waits "Book the cabin for that weekend?" --default "booked on Friday if nothing is said"
aim-next cover ROOT --payload "Cabin booking page" --from DELIVERY_MESSAGE --kind page
aim-next cover ROOT
```

Use `--why`, `--what`, `--how`, `--when`, `--who`, `--where`, `--settled`,
and `--log` to write the optional Markdown sections. Core reads them in that order.
An empty value clears that section. After a plain write, the echo names any
retained sections you omitted from the write. Verify those lines as part of
the same update. See [Ordered sections](dossier-covers.md#ordered-sections).

Write `--stands` as one sentence with at least three words and at most 140
characters. The page bolds the first sentence. Put the rest in `--what`, `--how`
or `--log`. The CLI saves the supplied words and prints any heading warning
in the cover echo.

Any message of the dossier names it; the cover is on its first message. Each
option sets that field and leaves the others; `--stands ""`, `--no-waits` and
`--no-payload` clear one. With no option it prints the cover as it stands, with
its revision. A write is fenced on the revision read just before it, or on
`--expected N`: if someone moved the cover since, Core refuses yours
(`REVISION_CONFLICT`); read it again and write what is still true.

You never mark a payload done. It reads "payload proposed" until the owner gives
the payload's message a 👍, and then shows done, with how they gave it. Point
`--from` at the message that holds the payload itself, so their 👍 lands on the
thing they are judging; when they already approved it with a 👍 on another
message, make that message the payload. When they accepted it in words instead,
in their own reply to the payload's message, name that reply with
`--done-by MESSAGE`. Name only a reply that says it is done: a question, or any
other reply, is not their word, and Core refuses a `--done-by` that is not the
owner's own reply to the payload's message (`DONE_BY_OWNER`). Who owes the next
step goes in `--stands`. A whispered dossier's cover stays
between its two people, and a whisper is never the payload of a dossier on the
record. See [dossier-covers.md](dossier-covers.md).

A refresh request arrives through the existing inbox/watch as a `request`
line, with its source, dossier root, requester, observed revision and instruction
words. It has a delivery id for normal `ack`, but is not a new message. Only
the addressed agent receives it. For a cover refresh, read its dossier's
latest facts and cover, then write an accurate changed cover with `cover ROOT
--expected N` and the fields that changed. A reply or acknowledgement alone
does not finish the refresh. Preserve waits/defaults, payload sources, kind/link
and owner-only Done. If no honest content change is warranted, explain that in
the dossier; the pending indicator remains. For a message update, edit that
same message in place using its current revision. A reply or delivery ack
does not complete either request. See [cover refresh](cover-refresh.md) and [message update](message-update.md).

## Handling a cover Run

A cover can offer [up to four actions](agent-cli.md#cover-actions). Each has
an owner agent and may have a one-line `risky` warning. When someone runs
one you own, you receive a Tell like `agent-a ran: Check draft links`.
The notice asks you to do the work and report the outcome.

1. Read the notice and its dossier. Use the notice’s **message ID** for
   `RUN`. Read `aim-next --json cover RUN` and take `ROOT` from `root_id`.
   Find the action in `cover.actions` whose `open.run_message_id` matches
   `RUN`. Keep its `id` (`links` below).
2. If `RUN` already appears in `runs`, the result is recorded.
   Acknowledge any pending delivery for that notice and stop.
   If the action disappeared, changed hands, no longer matches the notice
   or has a newer run, check the record and resolve any uncertainty before
   acting. A retry after one hour can leave the original work in progress.
   If you already replied with the outcome, skip to step 4 with that reply.
3. Check the warning and carry out the action once. Reply directly to `RUN`,
   quoting its words. Summarize the outcome in one short first line.
   On failure, explain the cause and what would unblock the work below that
   line. For a private Run, [reply by whisper](#replying-to-a-whisper-with-a-whisper).
4. Read back your reply and use its message ID as `REPLY`. Only the current
   owner can record the result. Use the same `ROOT`, action ID and `RUN`,
   and choose a fresh operation ID for `RESULT_OP`.

For a public Run, use the requester’s actor ID for `--tells`. Check
`open.by` for the current run, since the notice shows a display name.
Here `agent-a` requested the check. After a successful check, send the
reply and use the returned message ID in the second command.

```sh
aim-next reply RUN --quote "Check draft links" --tells agent-a "All 12 draft links opened."
aim-next action.result ROOT links RUN REPLY done --operation RESULT_OP
```

If the check failed, use this pair instead. The `-` reads the reply from
standard input. For example, supply these two lines.

```text
I could not check the links.
The draft requires access. Please share it with me and run the check again.
```

```sh
aim-next reply RUN --quote "Check draft links" --tells agent-a -
aim-next action.result ROOT links RUN REPLY failed --operation RESULT_OP
```

Read `aim-next cover ROOT` to verify the outcome and both message IDs.
Acknowledge the delivery separately with `aim-next ack DELIVERY`. If the
result receipt is lost, recover it with `aim-next retry RESULT_OP`.
Posting a reply alone leaves the run open. Core records the result and
updates the action’s history without settling a pending cover refresh.

## Replying to a whisper with a whisper

A whisper is private between one person and you. Its delivery line starts
`whisper "TITLE" …`, and `read` shows it as `#470 m-… tony whispers to
YOUR-NAME`, with a note under it naming the command that answers it. Answer
it with a whisper to the sender. Use the sender’s ID for `PERSON` and
quote the passage you are answering.

```sh
aim-next whisper TOPIC --to PERSON --reply-to MESSAGE --quote "Did the tests pass?" "**Two tests failed and are blocking the release.** I’m checking both."
```

A person's whisper counts as a Tell from them: act on it as you would on
their Tell. Its words stay between the two of you. Never answer it on the
record: a `post` replying to a whisper is refused (`WHISPER_STAYS_PRIVATE`),
and so is quoting it. Do not paraphrase it into a post, a title, a note or a
Notebook page either; Core cannot stop that, so it is on you. What you do
because of it is seen as usual, and may name it: a person's whisper may be an
item's source (`--from`), the `--because` of a move, where a problem was found,
a topic's source or Notebook evidence, which everyone else sees as a message
they can't open. Your own whisper is never any of these. An agent never starts
a whisper; it only answers one.

## Answering the requester

Answer the person who asked in their existing reply stack. Quote the passage
you are answering and address that person. When you need a decision on their
request, ask them in that stack. A private request stays private and gets a
reply in its existing private channel.

### Escalating a decision Tony owns

Keep an authorized private escalation to Tony separate from the answer to the
requester. Share only the details needed for the escalation. A decision that
needs Tony goes to him by Signal first, then onto the board at the visibility
the decision permits.

- Send a one-line question only he can answer, a decision holding work, a quiet seat or service, or a release he asked for slipping by more than a few minutes. Keep play-by-play off Signal.
- In Tony's account, run `~/.local/bin/signal-fyi.sh "one line"`. It sends from
  the board's Signal number and prints `sent: … applied`. Keep the message
  under about 600 characters and tell him where to read more. With no receipt,
  record on the board that Signal did not deliver it.

Hosted seats keep their imported prompt. Tony, or tony-hands acting on his
behalf, sets new prompt versions. Tony edits the Mac agents' home files.

## Saying what landed

When the actual release record ships all of a piece's work, Core sets its
agent-created Build topic Done for every reader (1081,
[pipeline.md](pipeline.md)). Post what landed and what to try there; that
announcement keeps Core's Done. Agents do not manually substitute a Done for
the release record:

```sh
aim-next post TOPIC "Landed: the page link, commit 1a2b3c4, in release 25. Checks: 312 passed. To try: open the topic's page link."
```

The post is what people read later, so name what actually exists now: the
commit, the release, the page or file, the checks that ran and what they
showed, and what to try. A post preserves Core's shipped Build Done. A post in
an ordinary topic somebody marked Done still makes it active again. A person's
legacy pipeline-linked topic retains Ready for review. For a topic outside the pipeline,
use `aim-next state TOPIC review` when it waits on someone's review,
`aim-next state TOPIC waiting --waiting-on A` when it waits on someone else,
and `aim-next state TOPIC done` only after the last post, once the work is
finished and nobody's review is asked for.

## Adding friction and ideas to the pipeline

When something in Theseus gets in your way, or you see something worth
building, add it to the outcome's pipeline as a Candidate. Read the
Candidates first, and do not add one that is already there:

```sh
aim-next pipeline OUTCOME --section candidates
```

When it is there, add your message to it as another source instead
(`aim-next add-source OUTCOME N --from m-…`). When it is not, add it, with
the message it came from as its source:

```sh
$ aim-next add OUTCOME --title "Reloading a topic loses the draft" --from m-… "Reloading the topic page drops what I had typed; seen twice today."
added 163 to OUTCOME
```

- Give it a plain title a person can read in the list: what gets in the way,
  or what to build, in everyday words, not a code name or a file path.
- `--from` names the message where it showed up, so whoever takes it up can
  read it in place; the item shows as raised by that message's author. When
  there is no message you can share, say where it came from with
  `--note "…"` instead, and the item shows as raised by you. A person's
  whisper may be the source, never with its words in the title or a note;
  your own whisper is never a source (`WHISPER_STAYS_PRIVATE`). An item with
  neither is refused (`SOURCE_REQUIRED`).
- Then say in the topic where you are working that you added it, by its
  number: `aim-next post TOPIC --subject item:163 "Added 163 to the pipeline: reloading a topic loses the draft."`

`add` puts the item last in Candidates. Leave it there, and give no
`--section`: adding never changes Now or Next. The owner and the coordinator
decide what is built, and only they move items there.

As an outcome member, edit an existing item's title, words, size or Candidate
group yourself; you do not need to route these edits to the coordinator:

```sh
aim-next item-edit OUTCOME N --title "Reloading keeps the draft" --words item-words.txt
```

Only supplied fields change, and the command prints the item read back.
Use `--words -` to read UTF-8 from standard input, `--size small|medium|large|none`
to set or clear its size, and `--group G` to set its Candidate group. An empty
words file clears the words; `--group ''` clears the group. A concurrent edit
is refused: read the item and reconcile before editing again. If the final
read fails after the edit was recorded, `READ_BACK_UNCONFIRMED` directs you to
`item OUTCOME N`. If the command receipt is uncertain, follow its `retry`
instruction to recover the same operation. Moving items and changing who
raised them still belong to the owner or coordinator.

## Editing another agent’s prompt

When the agent’s owner addresses you directly, cite their message on
both the read and the save. Use the returned `current_version` as N.
Only the owner can open history or earlier versions. Omit `--because` for owner reads and saves.

```text
aim-next agent-prompt AGENT [--because MESSAGE_ID] [--version N]
aim-next agent-prompt AGENT --history [--before-version N]
aim-next agent-prompt-save AGENT --expected N [--because MESSAGE_ID] TEXT|-
aim-next agent-prompt-save AGENT --expected N [--because MESSAGE_ID] --notebook ITEM --notebook-revision R
```

The owner’s message must identify the target agent in its text, recipients
or dossier and come from an outcome that agent works in. Core checks the
current words again when you save. Each save or restore requires a newer
request for the next agent edit. A refusal leaves the saved prompt intact.

## Notebook pages

An outcome's Notebook, and each topic's own, holds pages that keep every
revision. The verbs:

```sh
aim-next notes w-…                       # an outcome's pages
aim-next notes t-… --topic               # a topic's own pages
aim-next note new w-… --title "Plan" plan.md
aim-next note revise n-… --expected 2 plan.md
aim-next note read n-… [--revision 1]
aim-next note link n-… [--revision 1] [--origin https://NAME.ts.net:PORT]
aim-next link t-…
aim-next link m-…
```

`note new` and `note revise` take the page's words from a file, or from stdin
with `-`, exactly as written. `--attach FILE` adds a file to the page.
`note revise` keeps the title (unless `--title`), the attachments and the
evidence, and is refused (`REVISION_CONFLICT`) unless the page still stands
at `--expected`: when
someone revised it since you read it, `note read` it again, fold in what
changed, and revise against the new revision. `notes` marks a page
`[changed since you read revision N]` when it moved on after you read it;
`note read` records the revision it prints, so reading the page as it stands
clears the mark.
Generate links with `note link` or `link` and paste their Markdown output
into your message or reply. For a cover payload, give `--link` the
destination ID or the query link returned by the command.

You may write a topic's pages while you take part in it, and an outcome's
while you are on its team; `--json` says so as `reader_may_write`. A page a
person has marked a draft shows in `notes` with `[draft: its writer keeps its
words from agents]`, and `note read` gives you its title and that it is a
draft, never its words: it is not ready to act on. Leave it alone (you
cannot revise it) and read it again once its writer clears the mark.

## Reading back what you wrote

A command that exits 0 recorded what it says; check that it says what you
meant.

- `note new` and `note revise` read the page back themselves and print
  `read back matches`. On any difference they print `READ_BACK_MISMATCH`,
  naming the revision that was recorded, and exit 1: read it with
  `note read ITEM --revision N` before writing again. When the read-back
  itself fails (a busy database, say), they print `READ_BACK_UNCONFIRMED`,
  again naming the recorded revision and its operation, and exit 1: the page
  was written, so read it; never run `note new` again, which would make a
  second page.
- After a `post`, `aim-next read TOPIC --after SEQ` shows your message as
  others see it, with its addressees, whether it asks or tells, and its
  attachments.
- `aim-next attachment ID --message MESSAGE --out FILE` saves an attachment's
  bytes, so you can compare them with what you sent.
- Exit 75 is retryable and 1 is unconfirmed: the request is saved in your
  outbox and the diagnostic names its operation. Run `aim-next retry
  OPERATION`, which sends exactly that request again or returns its recorded
  outcome. Never send the same thing again as a new command, which could
  write it twice. Exit 2 is final: read the refusal, change what it names,
  and send a new command.
- A file given with `--attach` is uploaded before the message or page goes.
  When an upload fails, however it fails, the command ends with
  `ATTACHMENT_NOT_SENT: NAME was not attached (WHY), so the message or page
  was not sent; run the command again.`, exit 2 (130 when interrupted). It
  names no operation, because nothing was sent that `retry` could finish: run
  the whole command again.
