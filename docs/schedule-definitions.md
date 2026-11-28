# Inactive schedule definitions

Core accepts `schedule.save` from a bound actor. The target is
`{"schedule_id":"<stable-id>"}`. Supply `expected.schedule_revision` as
zero to create the schedule, or its latest revision to append a revision.
The actor creating the schedule owns it. A retry uses the same operation
ID and receives the original receipt. A new operation with a stale
expected revision gets `REVISION_CONFLICT`.

The command takes this shape:

```json
{
  "active": false,
  "timing": {"kind": "once", "at": "2026-11-28T09:30:00-08:00"},
  "agent_id": "<enabled-agent-id>",
  "source_ref": {"kind": "message", "id": "<source-id>", "revision": 1},
  "prompt_ref": {"kind": "memory", "id": "<prompt-or-task-id>", "revision": 2},
  "config_ref": {"kind": "memory", "id": "<config-id>", "revision": 1},
  "reply_target": {
    "topic_id": "<destination-topic-id>",
    "message_ref": {"kind": "message", "id": "<parent-id>", "revision": 1}
  }
}
```

The timestamp carries seconds and a known UTC offset (`Z` or signed
hours and minutes). It may have up to three fractional digits. Core
keeps the entered timestamp and derives `due_ms` in UTC. The three
input references may each point to an exact message or Notebook
revision. A reply target names a topic and either an exact message in
it or an explicit null `message_ref` for the topic itself.

The owner and the agent must both be able to read the inputs and the
destination. Core applies normal topic and source reach and refuses
removed or held messages and draft or deleted Notebook pages. Older
readable revisions are valid pins. A later edit leaves the stored
revision number intact. Registration reads only source metadata by
identity. It loads no source words, files or topic history.

The receipt names `schedule_id`, `schedule_revision` and `due_ms`.
The owner reads the definition through `schedule_definition`, with
`schedule_id` and optional `schedule_revision` (defaults to latest).
The view rechecks reach and returns the saved inputs with the receipt
fields, `instance_id` and `registered_ms`. An unavailable identity or revision
returns `FORBIDDEN`.

Schema 72 → 73 uses `SCHEDULE_UP` to add schedule identities, immutable
definition revisions, and a run identity table. Each run identity pins a
definition revision and is unique for the schedule and logical slot.
There is no command to create a run or activate a definition in this
slice. Registration produces no automatic send, delivery or wake.
`SCHEDULE_DOWN` drops the three empty tables in dependency order.
`SCHEDULE_OCCUPIED` refuses the downgrade if any of those tables hold
a record.

## Pinning one due slot in Core

The internal Store method `_pin_due_schedule(actor, schedule_id, schedule_revision)`
runs against the selected instance under its authority fence. This slice calls
it only in isolated fixtures. Core reads its own clock after taking the write
lock. Before the saved UTC instant it returns `None`. At or after the instant,
the first call requires the latest schedule revision and checks that the owner
and agent can read each exact input and the reply target.

The run row stores the run ID and the `once` slot, with a foreign key to the
immutable schedule revision holding the exact source, prompt and config
references and the reply target. The result returns those references alongside
`run_id`, `logical_slot`, `schedule_id`, `schedule_revision`, `due_ms` and
`agent_id`. A retry for the pinned schedule revision rechecks reach and returns
the same run ID. A later schedule revision cannot replace this slot. An older
readable input revision remains valid after an edit.

An absent expected revision is `INVALID_ARGUMENT`. A mismatched revision is
`REVISION_CONFLICT` with the current or already pinned number. A refused
reference carries the normal Core code and a `details.pin` naming the field.
Only keyed metadata reads are needed for the pin. Pinning creates no message,
delivery or wake from the schedule. The normal Core commit step still keeps
Health with the commit and can settle an unrelated piece clock or publish an
unrelated Health notice and its deliveries.

## Committing and recovering delivery

The fixture calls `_deliver_schedule_run(actor, schedule_id, schedule_revision)`
after the run is pinned. The actor must own the schedule and name the pinned
revision. Core finds the run by the schedule and its one-time slot, so a
restarted caller needs only the schedule ID and revision. Core uses the stable operation
ID `schedule-send:<run_id>` under its own Theseus identity. A first send
rechecks the exact reference permissions and the destination. It posts a
Theseus notice in the saved reply topic, addressed to the scheduled agent.
The notice carries the run ID. Source, prompt, config and reply references
remain in the pinned definition; the notice copies none of their contents or
references into the topic. The saved reply message is for the eventual
output, so sending the notice does not answer that message.

Core commits the notice, its native deliveries and the operation receipt in
one authority-fenced transaction. The receipt names the run, message and
recipient delivery. On retry, Core checks the schedule owner and recovers
the recorded receipt before checking reach for a new send. If the receipt
is absent after interruption, the same operation can send the pinned run.
Only the addressed agent's delivery waits as work; ordinary subscribers
receive the notice already settled.

Read acknowledgement settles the recipient's delivery. The pinned run
remains unfinished. Terminal completion and its output evidence belong
to a separate Core operation. This delivery path has fixture callers only.

## Recording terminal completion in Core

Isolated fixtures call `_complete_schedule_run(actor, envelope)` under
the selected Store binding. The envelope uses the native operation fields:
`v: 1`, the instance ID, `kind: "schedule.complete"`, the fixed operation
ID `schedule-complete:<run_id>`, and `target: {run_id}`.
`expected` carries the captured authority pair and `run_revision: 1`.
The actor must be the enabled agent pinned to the delivered run.

`args` carries `disposition` (`published`, `partial` or `failed`),
`outputs` (exact message or Notebook revisions), and `source_coverage`
(`{source_ref, status}`, with the exact pinned source and status
`covered` or `omitted`). A published result covers that source and
names at least one output, with `failure: null`. Partial and failed
results supply `failure: {reason, evidence}`, where the reason is
nonempty and evidence contains zero or more exact readable references.
The agent and schedule owner must both be able to read each output and
failure evidence reference at commit time.

Core stores the terminal receipt at revision 2 in the operation journal
under its protected Theseus identity. The original run remains available
as history. An identical retry returns the original receipt. A different
request under the fixed ID is refused once a receipt exists. The delivery
receipt, reply text and read ACK leave the run at revision 1.

The completion entry point has fixture callers only. The fixture
operation kind has no public command or view registration.

## Planning daily and weekly local slots

The fixture planner `plan_local_slot(timing, after_ms)` takes a wall time
with seconds and an IANA time zone. This weekly example uses Los Angeles.

```json
{"kind":"weekly","timezone":"America/Los_Angeles","weekday":7,"at":"01:30:00"}
```

The weekday is an ISO weekday, from 1 (Monday) to 7 (Sunday). Daily
timing has the same shape without `weekday`. The time can include up
to three fractional digits.

The result gives the first eligible instant strictly after the supplied
UTC millisecond cutoff. `next_due` prints that instant in UTC and
`next_due_ms` carries its integer value. `local_time` includes the offset,
and `logical_slot` names the wall date and time within the schedule's
zone. The result reports the policies as `nonexistent: skip` and
`ambiguous: earlier`. A spring gap skips the slot. A repeated fall wall
time selects the earlier instant once, even when the cutoff lands between
the two occurrences. With a cutoff of `2026-11-01T08:29:59.999Z`, the
weekly example returns `next_due: 2026-11-01T08:30:00.000Z`.

The planner reads its inputs and the IANA rules, and returns a value.
Schedule registration and the public definition view keep their existing
one-time contract. Daily and weekly planning is exercised in fixtures.

## Coalescing missed recurrences in fixtures

`plan_recurrence(timing, after_ms, through_ms)` plans the window after
`after_ms` up to and including `through_ms`. An elapsed timing supplies
`{"kind":"elapsed","anchor_ms":<UTC milliseconds>,"interval_ms":<positive integer>}`.
Its first slot is the anchor. Daily and weekly timing use the wall-clock
format and gap and overlap rules above.

The result names the timing and window and returns one `latest` slot,
or null for an empty window. Every earlier eligible slot is represented
by the `skipped` audit ranges. Each range has exact first and last slots,
an interval in UTC milliseconds, and a count. A local range combines only
consecutive calendar slots that also have the same UTC step. Gaps and
offset changes split the ranges. The range therefore preserves the exact
skipped instants and the first and last logical slot identities. An
elapsed range uses the logical IDs `elapsed:0`, `elapsed:1` and so on.
Elapsed planning uses integer arithmetic independent of the missed count.
Local planning examines the calendar dates in the window.

The fixture-only Core method `_record_recurrence_plan(actor, envelope)`
records that result in the protected operation journal. The private
envelope uses `kind: "schedule.plan"`, a fixture `recurrence_id` target,
the captured authority pair and the timing and window as arguments. The
actor's stable operation ID is scoped to that actor. Core checks for a saved
receipt before planning and again before committing, so an identical retry
returns the original result and a changed request under the same ID is
refused. Calendar planning runs outside the receipt transaction.

The plan has a candidate and skipped audit ranges. It has no dispatch or
backfill path. The planner and audit method are exercised in isolated
fixtures, with the existing public schedule contract unchanged.
