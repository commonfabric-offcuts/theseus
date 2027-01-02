# Refresh a dossier cover (738, updated by829)

A request records an immutable act and typed agent delivery. Its timed line appears on the dossier and in Reader.

Pressing the cover's refresh glyph asks its writer to rewrite it using the
latest facts in that dossier. The existing cover stays whole. A changed agent `stack.cover` revision after the observed revision completes
the request. The requested agent can also explicitly record that the cover is
already up to date. A reply, delivery acknowledgement, owner's automatic Done
revision, no-op write or elapsed time cannot complete it.
The existing browser indicator reports that a cover was requested. Core also
exposes live refresh status for clients that display it (2328).

Right-click an open dossier or a kept dossier in the right rail and choose
**Update cover** to make the same request. In the open dossier menu it starts
the section that includes File to wiki. In the kept menu it precedes filing
and Copy link. While a request is sending or awaiting the writer, the row shows its
status and cannot send a second request. An open dossier without a written
cover keeps its **Ask for a cover** action. When someone withdraws the opening
question, readers who can still see the dossier and its independent cover can
continue to request updates to that cover.

`stack.cover_refresh` targets the dossier's first `message_id`, takes empty
`args`, and requires `expected.cover_revision`. CLI `cover MESSAGE --refresh`
uses the same command as HTTP `/api/command`; `dossier_cover`, message acts and
stack positions carry the same Core-owned refresh state. Positions expose
`cover_refresh` directly when there is a request without a written cover. The ordinary operation
receipt deduplicates retries. Core additionally coalesces live or recently asked requests across actors and tabs. After a
request has been quiet for 20 minutes, the same action on the current cover
revision asks again. It also asks again following an explicit no-change result.
Ask again settles a still-pending old delivery and closes its Health watch in
the same transaction as the new request and wake. An older observed revision
cannot start a new request.
The pending operation identity, requester, observed revision, recipient and request
identity are durable in append-only act history. Nothing schedules another prompt on a timer.

For several covers, [the selection read and batch command](reply-stacks.md)
use the same eligibility, revision and delivery rules. One operation covers
up to 100 distinct roots in one topic. A coalesced root is skipped. Any
refusal prevents all new requests.

Core records one request in the existing delivery queue, addressed only to its
agent. It creates no reply, unread mark or subscription delivery. Current source
reach and closed outcome checks apply; instructions are visible only through
the recipient's delivery. The request asks for one standing sentence, with
Settled available for a closed cover. No model call, route discovery or scheduler is introduced.

For a first cover, prefer the author of the latest agent reply visible to the
requester in the dossier's current membership, including any joined dossier.
The opening message and human replies are ineligible. An unavailable replier
falls through to the recorded writer and then the configured coordinator. An
existing written cover keeps its recorded writer preference.

Recipient default for a written cover: the recorded current cover writer, when enabled, an agent,
and still able to read this dossier root as the same root. Otherwise use the
outcome's explicitly configured coordinator, under those same checks. Neither
the dossier's human author nor an arbitrary team member is a fallback. A request
to oneself is refused because the normal delivery path does not deliver to its
sender. No eligible recipient is an honest refusal, with the cover untouched.
An absent/failed wake route leaves durable pending work. The timed request line
remains; Core does not claim a writer has accepted it. Pre56 generated request
messages remain intact and keep their original indicator links.

Schema 48 adds topic-owned `cover_refresh` acts and a separate writer record.
Existing cover
values, attribution, history, waits, payload kinds/links and owner-only Done are
unchanged. Historical writer attribution is reconstructed from the last cover
revision whose non-Done content changed (including `done_by`), rather than an
owner's automatic Done revision. Subsequent changed cover writes record the
writer explicitly. A changed write by an agent, leaving a nonempty cover,
completes pending refresh in the same transaction; human edits cannot stand in
for a writer's response. A newer agent with existing cover-write access may take over the cover.
Clearing the cover while pending leaves only the request indicator, without
restoring cleared content.

Only a real hosted turn handoff of that exact typed delivery records `taken_ms`
and `attempt_id`. The native handoff carries the listed refresh delivery IDs,
so a quiet wake, a clipped notice, or unrelated work in the same cursor range
never implies pickup. Releasing a held message can reset the aggregate cursor
while a named refresh is still held by the live turn. If the start receipt is
lost after a prompt or builder wake reserved the start, Core can recover the
listed refreshes when native history confirms that reservation's client ID.
When the turn ends, Core clears the pickup fields and records `last_turn_ms`
if the same request and attempt are still active.

For pending requests the read projection exposes `phase` of `asked`, `updating`,
or `quiet`. `quiet_at_ms` is twenty minutes after the later of `at_ms` and
`last_turn_ms`. It is null while updating. Time passing needs no write.
Acknowledging or cancelling a delivery does not count as a handoff.

The addressed agent can run `aim-next refresh-done REQUEST_ID`. This sends
`refresh.complete` with `target: {request_id}`, empty args, and the ordinary authority and operation
envelope. No content revision is required in `expected`. The current request must
still be pending and readable by the addressed agent. For a cover, its
message must still be the dossier root. The act records `state: completed`,
`completion: unchanged`, completion time, and `expires_ms`. Its
`phase: up_to_date` is visible for 24 hours or until the next content change.
The content revision and unread marks are untouched. Both content edits and
explicit completion retain the immutable request in history.

Message and cover acts reach readers through the normal versioned topic
changes feed, including readers viewing pins. Message, cover and dossier pin
summaries expose `refresh` and `refresh_revision` for their current piece. A
picture pin exposes the carrier's message refresh with its `update_message`.
Each write advances the refresh act revision. Timeout-driven phase changes are derived from the same deadlines
on each read, so clients can use the deadlines while their page is open.
A dossier joined elsewhere keeps its old request in history. A write to the
new root cannot complete the old request.

The browser keeps an unconfirmed command under its instance, actor and root,
with captured authority, before sending it. It retries that exact envelope; a
recorded refusal releases it for a new deliberate press. A changed authority
never silently rebinds it. Storage refusal sends nothing. Cross-tab races are
coalesced by Core in its write transaction. Their checks are named below; pass evidence belongs to an exact tested commit.



In floating windows, the header replaces the update glyph with the existing
waiting dots when the request starts. A message window's hover bar shows the
same state without a second live announcement. Both controls keep their
space, and the dots stop moving under reduced motion. The writer's update
restores the glyph with an Updated tooltip for six seconds. A failure restores
the control and gives the reason in a row between the header and message
body. The window fits the extra row when space allows. The status clears
on retry or when the window closes. A reopened window can still retry an
unconfirmed request with its saved operation. Legacy request links still
open their request message.

## Checks (item 738)

`tests/test_cover_refresh.py` uses real temporary Core records for recipient
selection, publication, same-operation retry/coalescing, authorization, privacy,
stale revisions, owner-only Done, human/no-op/empty writes, atomic completion,
rollback, root joins, reopen continuity and explicit schema 47 to 48 migration.
The act ledger retains executable source breaks for these boundaries.

`tests/cover_refresh_native.mjs`, imported by `topic_reading_native.mjs`, is
selected by `item 738` in `native-reading` and `native-webkit-reading`. Its native
pointer, touch and keyboard acts cover the sheet, singleton pills and Reader,
at 320, 375, 390 and laptop widths in light and dark. It captures unchanged
live94 source before images and candidate idle/busy/pending/reload/completed
states; Core's actual agent cover command supplies completion. Transport,
read-only storage, unavailable writer and missing-cover cases retain honest
state. Source controls measure lost pending, visible pending text and a 1px
hit target, then require exact byte restoration. Geometry names its 1 CSS px
rounding tolerance and the undersized-target control must still fail.

Retain source hashes, results, phase evidence, cleanup and visual observations at the tested head.


The singleton refresh button receives its own first tap, like the pending
request link. The card's first-tap selection handler exempts this refresh glyph;
its native singleton cases caught the original swallowed tap in both engines.
The shared waiting dots keep their existing reduced-motion behavior.

The bounded correction keeps the same approved product behavior and preserves
caught storage/transport errors as causes. Native Reader helpers reveal the
actual reply through its dossier owner (head/folded/open) before activation.
Keyboard receipts retain trusted key events, focus, rendered target facts and
a failure image; a stalled WebKit Option-Tab is compared with native plain Tab
on the same control. A source mutation removing its tab stop must fail, and
exact source restoration must restore keyboard activation.

The native cases save actual typed writing before requests and compare writing
and To through request, reload, request-link navigation, refusal and recovery.
Comparison captures settle real baseline read reports before holding subsequent
reports to keep the same read state. Completed covers are brought into view.
Actual animation-frame samples and human/no-op/owner-Done screenshots describe
only the intervals they record; they are not a claim about unobserved frames.
All new evidence remains pending until the allocated pool returns.

A trusted, uncancelled Tab can remain on the expanded cover summary in WebKit
for both native Option-Tab and plain Tab. The Reader therefore owns the Tab
boundary within its cover: eligible summary/controls in document order, then
the next Reader stop; Shift-Tab follows the same order backwards. Disabled and
negative-tabindex controls are skipped. A WebKit applied-source control removes
this boundary and must reproduce the actual native access failure before exact
restoration restores activation. This is keyboard access, with the approved
cover presentation unchanged.

Image comparison captures use the same native writing state in the live-source
and candidate Reader. They capture expanded writing separately, then fold it on
a phone by its source tap before comparing the visible cover. Every item-738
capture waits for actual finite animation.finished, an animation frame and an
opaque Reader, and retains that qualification receipt. An in-flight transition
or mismatched writing state is not accepted as an equal-state comparison.

The waiting animation is the only visible progress indicator from the initial click. Accessible control names and refusal or error text remain available.

The six phone source-entry trails at 8fe establish a separate product keyboard
fault: native backward Tab arrives on the source article, outside the existing
inside-cover branch, and reaches no control. They establish no internal engine
cause. The Reader also owns backward entry from that article when its preceding
eligible stop belongs to the cover. It enters that stop in document order,
including payload and request links, then uses the existing cover order. Hidden,
disabled and negative-tabindex stops are skipped; writing, To and selection keep
their existing owners. No shortcut or test focus substitute is added.

The WebKit applied-source case removes only this article-entry branch on disk.
It repeats the native writing/source tap and backward keys, asserts the first
delivered native key enters the preceding eligible cover control, and restores
the exact candidate before repeating that same path through request navigation.
The inside-cover mutant and its summary-start control remain separate. The declarations retain all 73 case identities and six phone lifecycles.
