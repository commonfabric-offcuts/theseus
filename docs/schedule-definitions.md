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
