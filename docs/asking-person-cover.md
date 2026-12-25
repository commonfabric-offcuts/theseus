# Asking a person sets the dossier's wait (item 759)

An agent's public question to a person uses the following rules.

1. NEW linked cover asks clear per question: an eligible answer to that exact
   ask and nothing else, with ONE CONSISTENT attention and cover result.
   Already-recorded legacy asks retain broad clearing until settled. Topic
   attention must not erase a new ask while its cover still waits.
2. A factual/free-response ask MAY explicitly state it offers no choices and
   promises NO default, with its reason shown plainly. Missing metadata
   altogether REFUSES. Never invent a promise or implied go-ahead. Supplied
   options/default remain literal and visible. Ordinary human writing retains
   its current experience.

## Shared publication contract

An agent Ask addressing humans supplies `ask_wait` on `message.post` or saved
writing for a prepared send. It contains `root_id` (null for a new root),
`cover_revision` (0 for a new root), and `questions`: one entry per addressed
human other than the author. Each entry has `actor_id`, `text`, `options`
(a list of literal strings), `default` (literal string or null), and `reason`
(null unless options are empty or default is null; then nonempty words).
An empty options list explicitly means no choices; null default explicitly
promises no default. No field is inferred from prose. Text is at most 300
characters, each option/default 200, reason 300, at most four options and
four new questions per act. Literal supplied words are kept, not folded.

A question with explicit choices may include `closes`, a zero-based integer
index into `options`. The designated label must contain “Mark done”
case-insensitively. Omit the field on ordinary Asks and go-ahead questions.
Core keeps the index with the linked question and exposes it with the choice
row. Choosing that option records the answer and archives its dossier for
the chooser in the same transaction. The archive clears that person's New
through the answer and carries the Ask and answer IDs. Closure requires a
current marked choice in the original linked dossier and outside the chooser’s
Trash. A choice on a moved Ask still records its answer. Mark done sends
starred dossiers to the Archived shelf and retains their stars.

A public Tell by the original asker in direct reply to the Mark done
choice leaves that person's dossier closed while the same Done archive
still applies. Its delivery is settled for that person and the archive
boundary advances in the same transaction. A later Ask, a different
author, or a reply to other writing follows the ordinary return rules.

When the choice archives the dossier, the receipt includes
`archived: {root_id, through, aside_revision, before}`. Core captures
`before` for the chooser in the same transaction, just before archiving.
`before.below` is true if the dossier was still archived. A newer directed
reply or Ask can already have returned it to the feed. `before.order_key`
is the original numeric [order key](dossier-order.md), including any fraction.
Replay returns the stored receipt, so older receipts can lack `before`.

The shelf shows ✓ Done. Offer Undo only when `before.below` is false.
Undo sends `stack.aside` for `root_id` with `through: null` and
`key: before.order_key` at the returned `aside_revision`. If an acknowledgement advances the
revision, Undo can retry while the archived entry still names the same Ask
and choice reply. The answer stays recorded.

Required `ask_wait` metadata applies only to public agent Asks to people. Internal health
notices still use the existing internal `_publish(topic=...)` boundary, with
Theseus disabled. External commands and views still require an enabled actor;
unavailable named recipients retain `INVALID_RECIPIENT`. No internal-actor
exception is added to external validation.

Every publication path shares Core `_publish`. Missing/invalid metadata refuses
with a correction before message, delivery or cover effects. Metadata without
an agent Ask to humans refuses too. Humans acquire no required metadata or UI.
CLI post and reply supply a question from the agent's last authored line
ending in `?`, or the first nonempty authored line if there is none. They skip
quote lines and strip leading @names. An Ask with no remaining line uses
"Please respond to this message." Give `--option` choices and a `--default`,
or use `--go-ahead` for permission. A person can press **Other…** and write
their own answer. A bare agent Ask to a person gets `CHOICES_NEEDED`
before uploads. Replies read the actual dossier root and cover
revision. Explicit `--ask-wait JSON`
metadata is preserved. A saved operation reuses its original metadata, so a
repeat does not pick up a newer cover revision; changed writing or addressing
under that identity still refuses. Raw CLI commands and HTTP require the
complete Core object, with choices for each person or Go ahead. Recorded
open-answer Asks keep their existing answers and receipts.

`post` and `reply` also accept `--decide PERSON` for a decision by an addressed
person. The body starts with its question. Supply `--option` labels or
`--go-ahead`, and supply a `--default` for the time the decision is open. This
uses the same linked Ask and exact-answer settlement. If the CLI prompts for
confirmation on a choice-shaped Tell, `--no-decision REASON` records
`no_decision` in the `message.post` request and its committed operation receipt.
It leaves the message's text and its Tell intent intact.
When an Ask with choices contains several questions or numbered items, post
and reply give a note on stderr and still send it. The count skips quotes and
fenced code. For `target --ask-in`, the plain CLI suggests choices when the
final authored question has “or” and the wait has no options.

For explicit choices on `post` or `reply`, `--closes TEXT` designates one
`--option` by its exact label. For example, `--option "Looks right · Mark done"
--option "Keep open" --closes "Looks right · Mark done"` records index 0.
A repeated operation must designate the same choice. When asking Tony
for a verdict on finished work, including Ready for review asks on a
cover, offer “Looks right · Mark done” first and use it as the default.
The browser displays the choice with a check glyph and reads its full action
as “Looks right, and mark this dossier done”. The receipt records the exact
option text.

After dotted a.m. or p.m., the splitter keeps a lowercase continuation in the
question. A capitalized word there starts a new sentence unless it is UTC, GMT,
PT, PST, PDT, ET, EST, EDT, Pacific, Eastern, Central, Mountain, or the full
English name of a weekday or month. For example, it keeps “5 p.m. UTC” together
and starts a new sentence at “What time?” in “5 p.m. What time?”. This rule is
limited to the listed words and dotted times. Unlisted zone names, calendar
abbreviations and unusual sentence casing can produce a missed or extra hint.

Prepared snapshots retain the exact object. Opening publication
that carries no ask remains unchanged.

Core resolves the dossier at publication. A reply must name its current root
and cover revision; a new root uses null/0. A changed root or stale cover refuses
the entire act. The linked wait records the generated question message, source
revision 1, addressed person and publication root in schema 54. Existing asks
have no link rows and retain their legacy meaning; migration never reinterprets
them. Downgrade refuses once any link exists, even settled. A wording edit
advances active linked waits to the saved message revision in the edit
transaction. The question metadata and choice positions are retained.
Private asks remain forbidden.

In the same transaction Core appends cover waits, retaining existing stands,
payload and independent owner waits. Linked waits carry `ask_id`, `revision`,
`actor_id` and the literal question metadata; manual cover edits cannot clear
or replace them. They are distinct from the outcome owner whose record gives
payload Done. Exact operation retries return their original receipt, even if
an answer has since changed the cover. A changed request needs its own identity.

An eligible exact reply by the addressed human (public, or whispered to the
asker), their qualifying thumb and its Undo, or the existing record-owned
settlement rules update the linked wait and attention together. When the
person replies with an Ask to the original asker, their question waits on
the asker and the original choice stays on the cover. Unrelated public
writing retains broad clearing for legacy asks only. Multiple linked
questions remain independent; attention's oldest ask points at an open one.
Leaving a topic releases that person's waits by the existing reach rule.
Private answer ids/words never enter public cover history.

## Commit a displayed choice

`message.choose` takes `target.message_id` (the Ask),
`expected.message_revision` (the revision displayed with the choices), and
`args.ordinal` (the zero-based position in the addressed person's options).
Core requires the addressed human, a still-active linked wait, and a revision
that matches both the current Ask and the linked question. A press made
against an earlier revision is refused. A refreshed Ask uses the advanced
choice revision. For older edits whose choice revision is still stale, the
card and cover show the options as muted text and offer Other… to write an
answer.
Other… opens a reply headed “Answering [asker]'s question.” A default reply
to the asker goes as a Tell and settles the writer’s wait. The cover briefly
shows “✓ You answered” with the time. A question mark in the writer’s own
words or choosing “Ask [asker] back” leaves the original question open.
Question marks in quoted passages do not count. A go-ahead or a record-owned
decision keeps its settlement path.

On a dossier cover, choosing an option sends the words and files in that
cover’s Ask field with the answer. The field says “Your note goes with the
option you pick.” The Ask button and ⌘↵ still send a separate question to the
keeper. If the keeper becomes unavailable, the reader can still edit the
note and remove files before answering. Reply… and Other… move the writing
into the reply to the selected Ask. If an older question links to a newer
message and only Reply… is available, the composer opens on that message
without quoting the old question. An occupied reply composer keeps its own
draft, and the cover keeps the note.

`message.choose` and `message.answer` accept optional `args.note` and
`args.attachments`. Supplying either requires words after trimming or at
least one ready attachment that belongs to the sender. Core publishes the
choice label or go-ahead answer, then a blank line and the trimmed note
when present, with the files on that same public reply. The cover waits
for uploads and clears its saved draft only after the exact operation commits.
A refusal keeps the writing. An uncertain retry uses the original payload,
and a late receipt leaves newer writing alone. `message.close_stale` accepts
neither field.

The note and files leave the recorded decision unchanged. The result names the
Ask and topic in `message_id` and `topic_id` and includes
`choice: {reply_id, option, ordinal}`. The existing link's JSON stores that
same `choice` in the same transaction. A wording edit preserves that answer's
recorded question revision. If ordinary reply removal reopens the wait, the
active link carries the question at the current message revision and clears
the previous choice.

An exact operation replay returns its original receipt. A new press for an
inactive wait, an outdated revision or an invalid position is refused before
sending. Thumbs-up that answers Yes and its Undo retain their normal behavior.

A choice or a go-ahead pressed on the page shows its chosen look on the
first paint. The local selection also marks that person's wait as met while
Core settles the command. The topic title, Reader header, Dock row
and outline count reflect the wait on that paint. The control shows Saving…
after one second.
A matching recorded receipt settles the selection immediately. Background
reads retire the local choice once they confirm the Ask’s answer and still
reconcile later changes, including Unsend. A definite refusal restores the
previous choices and explains what happened in the reader’s words. Try again
is available for a retryable refusal while the pressed chip can still answer
the same revision. When a receipt is unconfirmed, the selected option stays pending
and pressing the same option checks the original operation.

## Close a stale choice

`message.close_stale` takes the same Ask target and expected message revision
as `message.choose`, with `args.generation` set to the displayed
`stale_generation`. A reopened wait advances this generation. The addressed person can close a waiting
multiple-choice Ask or a linked go-ahead decision with a default. Core
publishes a Tell to the asker in the existing stack and settles the same linked
wait. The Ask remains open on the page for Reopen. The result's `choice` includes `kind: "stale"`, `reply_id`, the reply
words in `option`, and `ordinal: null`. Choices and go-ahead answers are
available again after the stale reply is reopened.

`message.reopen_stale` takes the Ask target and `args.reply_id`, the exact
current stale reply. The person who closed the Ask or the original asker can
withdraw that generated reply while its original words still stand. Core
records a retraction and reapplies the existing reply-removal rules for the
addressed person's wait. The result identifies the Ask, topic and retracted
reply. A later stale reply, a regular choice or a reply written in words cannot
be withdrawn by this command. Both commands keep their original operation
identity when retried.

After any choice has been written, roll back the choice command while retaining
the preceding compatibility change. It clears settled choice metadata when a
wait reopens and excludes it from the active waiting cover.

## No reply needed on a plain Ask

A person asked directly by another person can close their own public wait
with `message.no_response`. Send the Ask as `target.message_id`, its displayed
`expected.message_revision`, the usual authority pin and empty args. The
question exposes `can_close_no_response` while this is available. Go-ahead
and linked questions keep their existing actions.

Core writes one public Tell in the same stack with no addressees, so the
asker can see it without a Signal. Other recipients keep their waits.
The receipt identifies the Ask, topic and generated `reply_id`. The closer
and asker see `no_response` with `reply_id`, `by` and `at_ms`, and
`can_reopen` while that reply can still be withdrawn. For multiple closers
the asker also sees each entry with its own eligibility in `no_responses`.
A hand-written cover wait naming that Ask exposes the action to its
recipient. After closure, `cover.no_responses` carries the matching
`ask_id` and closing entry so Reopen stays reachable on the cover.

Use `message.reopen_stale` with that Ask and exact `args.reply_id` to retract
the generated reply and restore its author's wait. An edit or another answer
prevents this. Core identifies the closing operation from the reply's author
and operation ID. Copying its words grants no authority. Keep the operation
ID and original request on retry for both actions.

When a wait returns, `no_response_retracted_through` gives the latest
retracted close's `reply_commit_seq`. Lists can clear saved feedback up to
that commit even if they missed the removal event in another tab. A delayed
read cannot clear a newer close or a request still in flight.

## Read the active questions and recorded choices

The normal message page, message source and delivered message add
`ask_choice` to a readable public reply made by choosing. It contains
`kind: "choice"`, `ask_id`, `question_revision`, `actor_id`, `reply_id`,
`option`, `ordinal` and `at_ms`. Core matches the stored reply ID against
that reply's actual parent and author. A thumb and ordinary writing keep their
existing fields, including when the written reply exactly matches an option.

The Ask's `question.choice_rows` contains current choices and recorded choice
answers for its linked people. Each row has the recorded question metadata,
`can_choose`, and `answer` (the same `ask_choice` object or null). Cover
Waiting keeps its existing question fields and adds `can_choose` when it can
show the linked choice. The dossier cover and message stack position provide
`answered_choices` alongside the cover itself, with up to eight rows, newest
answer first. A cover can have these rows after its last wait clears.
When it has no authored content to show, the same reads carry
`answered_choices_at_ms`, the recorded cover revision's write time.

The reader must be able to read the public Ask and reply. A held or removed
source contributes no choice provenance. The cover summary reads the
existing link records, including choices written before the projection.
It filters to the requested root, orders the linked reply records by their
answer time, and takes eight rows at most in the same cover read.

The same views project stale answers with `kind: "stale"` and no selected
ordinal. Choice rows and Waiting expose `can_close_stale` when the reader can
close the Ask. A settled row exposes `can_reopen_stale` when the reader can
reopen it. The card, Waiting and Reader use those permissions.

The existing cover sheet and singleton pills, Reader and CLI readout show the
actual person, question, literal options and default, or plainly "No choices"
and "No default promised" with the supplied reason. No new surface is added.
