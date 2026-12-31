# Server-owned openings, team membership and schema upgrades

Theseus keeps every durable product fact in Core. This document is the
contract for three pieces that make several outcomes usable by a real team:
private opening drafts that publish a new topic in one act, outcome
membership and ownership kept by the outcome's owner and coordinator, with operator actor registration, and versioned schema
upgrades for an existing instance.

The browser is a cache and an outbox. It may hold writing that Core has not
yet acknowledged and the exact command envelopes it has sent or is about to
send. It never decides that a save, publication or refusal happened.

## Schema version 9

`SCHEMA_VERSION` becomes `"9"`. Version 9 adds one table and one index:

```sql
CREATE TABLE openings (
  id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES actors(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  topic_id TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','published','discarded')),
  payload TEXT NOT NULL,
  publish_operation_id TEXT,
  message_id TEXT REFERENCES messages(id),
  PRIMARY KEY(actor_id,id))
CREATE INDEX open_openings ON openings(actor_id,workspace_id,id) WHERE state='open'
```

`payload` is canonical JSON `{title, participants, body, attachments}`.
It also holds the destination `folder_id` when a folder was chosen.
Attachments are stored as `{id}` references while drafting. An opening is
private to its actor; nobody else can read it, list it or receive a
delivery for it.

## Commands

All commands use the existing envelope (`v`, `instance_id`, `operation_id`,
`kind`, `target`, `expected` with the captured `authority`, `args`), the same
transaction, deduplication by actor and operation ID, and receipt shape.
Refusals are recorded unless the code is `INVALID_ARGUMENT`.

### `opening.save`

- `target`: `{opening_id}`. `expected`: `{opening_revision}` (required).
- `args`: exactly `{workspace_id, topic_id, title, participants, body, attachments}`,
  plus an optional destination `folder_id` and the optional `source_message_id`
  the topic answers (see [sources.md](sources.md)). A null or omitted
  `folder_id` leaves the destination unspecified. Every save carries the
  whole writing; nothing is merged.
- Creation is `opening_revision: 0` for an ID this actor has not used. It
  checks that the actor can access `workspace_id` and that `topic_id` names
  no existing topic and no other opening (`REVISION_CONFLICT` otherwise).
- A later save must keep the same `workspace_id` and `topic_id`
  (`INVALID_ARGUMENT` otherwise) and match the stored revision
  (`REVISION_CONFLICT` with `current_versions.opening_revision`).
- A published or discarded opening refuses with `OPENING_CLOSED`.
- `title` and `body` are bounded text and may be empty while drafting.
  `participants` is a list of distinct actor IDs, at most
  `topic_participants - 1`, each naming an existing actor. Attachments go
  through the existing attachment reference check; pending media is allowed.
- Result: `{opening_id, opening_revision, state: "open"}`. The change feed
  records `("actor", actor, "opening", opening_id, revision)`.
- A duplicate participant is `INVALID_ARGUMENT`, an unknown one
  `INVALID_RECIPIENT`, and too many `TOO_MANY_PARTICIPANTS`. A writer can
  reuse another actor's ready file through a visible message in the same
  outcome under the [message attachment rules](agents.md). Core checks
  access again on publication.

### `opening.publish`

- `target`: `{opening_id}`. `expected`: `{opening_revision}` (required).
- `args`: `{}`, or `{seen}` for an opening that answers a message (see
  [sources.md](sources.md)). The saved revision is the content; the request
  cannot supply or override writing.
- In one transaction Core checks that the opening is open and at the
  expected revision, that the actor can still access its workspace, that
  `topic_id` is unused, that the title is not blank, that every participant
  is enabled, and that every attachment is ready. It then creates the topic,
  its participants (the author plus the saved participants) and the summary,
  and marks the opening `published` with `publish_operation_id` and
  `message_id`.
- An agent opening from a message takes the source topic's home in that
  outcome at publish time when the opening has no explicit folder. See
  [topic-list.md](topic-list.md#start-a-topic-from-a-message).
- When a folder is chosen, publication checks it belongs to the opening's
  outcome and places the new topic there in the same transaction. A missing
  or out-of-outcome folder returns `FOLDER_NOT_FOUND` and leaves the opening
  unpublished. The receipt adds a `placement` result with the shape of a
  `folder.place` result. Undo restores the topic to the outcome's top level
  and leaves its writing intact.
- The opening message is the saved body and attachments, published with its
  deliveries exactly as an ordinary publication is. With no body and no
  attachment, an opening that answers a message opens with that message's
  words quoted (each line after `> `, with a quote reference to it; cut at
  its end if the whole would pass the body limit). With no body, no
  attachment and no message answered, or a source with no words, a title
  alone starts the topic with no message: it becomes the outcome's latest
  activity, its version advances once, and each participant other than the
  author gets `("actor", member, "participation", T, version)`.
- Result: `{opening_id, opening_revision, topic: {id, version}, message_id,
  delivery: {queued, unavailable_subscribers}}`; `message_id` is `null` when
  the topic started with no message.
- A retry with the same operation ID and envelope returns the recorded
  receipt. A different operation ID on a published opening refuses with
  `OPENING_CLOSED`, recorded, and the `opening` view links the result.
- A recorded refusal leaves the opening open and unchanged. The person can
  correct it, save, and publish with a new operation ID. The refused
  writing is not kept separately: nothing was delivered, and the next save
  replaces the private draft on purpose.
- Refusal codes, all recorded: an unknown or another actor's opening is
  `FORBIDDEN`; lost workspace access `FORBIDDEN`; a used topic ID
  `REVISION_CONFLICT`; a disabled participant `INVALID_RECIPIENT`; a blank
  title `EMPTY_TITLE`; an unready attachment `ATTACHMENT_NOT_READY`.
  Participants are checked before the
  title, because the creation step is shared with the earlier prepared
  openings.
- Publication and discard each advance the opening revision by one, so the
  change feed records `("actor", actor, "opening", opening_id, revision)` with
  a new version when the opening closes. The result's `opening_revision` is
  that closing revision.

### `opening.discard`

- `target`: `{opening_id}`. `expected`: `{opening_revision}` (required).
  `args`: `{}`.
- An open opening becomes `discarded` and leaves the unfinished list. Media
  is not deleted. Discarding a published or discarded opening refuses with
  `OPENING_CLOSED`.
- Result: `{opening_id, opening_revision, state: "discarded"}`.

### Who organises an outcome

An outcome has one owner (`owner_id`) and at most one coordinator
(`coordinator_id`). Both organise the outcome and can change its team.
Removing the coordinator clears that choice. When the role is vacant,
the next enabled agent added to the team takes it.
They, each human outcome member and the topic's creator can rename and archive
the topic, say where it stands and remove participants. Any topic reader may
add a person or agent with `participation.set`. Any outcome reader can choose
a coordinator from the team with `workspace.coordinator_set` ([agent-settings.md](agent-settings.md)).
Only the owner hands the
outcome on (`workspace.owner_set`), and the owner can never be removed from the
team, by the coordinator or anyone else. The `wakes` notice for agents whose
work waits in the outcome while wakes are not going out goes to the owner
alone. Reading is unchanged: the owner and every member read the outcome.
With no coordinator, the owner alone organises it. A topic read carries
its outcome's `owner_id` and `coordinator_id`, as the `workspace` view does.
Core also returns `reader_manages` for the topic controls. The team panel's
member controls remain with the owner and coordinator. The owner's chip
offers no removal action.

### `workspace.update`

- `target`: `{workspace_id}`. `expected`: `{workspace_revision}` (required).
- `args`: `title`, `purpose` or both, and nothing else. An outcome is
  created with its title alone; whoever organises it says what it is for
  afterwards, in place on its page.
- Only its owner or coordinator may change them (`FORBIDDEN` otherwise). A
  blank title is `EMPTY_TITLE`; either text past the body limit is
  `BODY_TOO_LARGE`.
- A change bumps the workspace version and records
  `("workspace", W, "workspace", W, version)`. Nothing changed advances
  nothing and returns the current state.
- Result: `{workspace_id, title, purpose, version}`.

### `workspace.member_set`

- `target`: `{workspace_id}`. `expected`: `{workspace_revision}` (required).
- `args`: `{actor_id, present}` with `present` a boolean.
- Only the workspace's owner or coordinator may change membership
  (`FORBIDDEN` otherwise). The owner cannot be removed (`OWNER_REQUIRED`),
  whoever asks. Adding requires an enabled actor and respects
  `workspace_members`. A no-op still advances nothing and returns the
  current state.
- A change bumps the workspace version and records
  `("workspace", W, "workspace", W, version)`,
  `("outcome", W, "workspace", W, version)` and
  `("actor", member, "workspace", W, version)`.
- Removal ends workspace access. Topic participation that the member holds
  separately is unchanged. Removing the workspace's coordinator also clears
  `coordinator_id` in the same change, so the workspace never names a
  coordinator who is not a member.
- A topic waits only on someone who can read it. Each of the workspace's
  topics that the removed member can no longer read, and that waits on them,
  stops waiting on them in the same change: the topic version advances, with
  its usual topic and workspace change rows, and the member gets
  `("actor", member, "waiting", T, topic_version)`. The workspace version
  then advances once more, so it can rise by more than one.
- Result: `{workspace_id, actor_id, present, version}`.

### `workspace.owner_set`

- `target`: `{workspace_id}`. `expected`: `{workspace_revision}` (required;
  without it the command is refused before anything is looked up, unrecorded).
- `args`: `{owner_id}`.
- Only the current owner may hand the outcome on (`FORBIDDEN` otherwise,
  the coordinator included). The new owner must be an enabled registered
  actor (`INVALID_RECIPIENT`) who is already on the team (`NOT_A_MEMBER`);
  add them with `workspace.member_set` first.
- Naming the current owner advances nothing and returns the current state.
- A change makes `owner_id` the new owner and keeps the former owner on the
  team as an ordinary member, whom the new owner may later remove. The
  coordinator is unchanged. The workspace version advances by one and the
  change records `("workspace", W, "workspace", W, version)`,
  `("outcome", W, "workspace", W, version)`,
  `("actor", new_owner, "workspace", W, version)` and
  `("actor", former_owner, "workspace", W, version)`. Topic versions do not
  change, though a topic's `owner_id` (read through its outcome) does; an
  open topic page learns of it from the `outcome` key in its topic's changes
  ([changes-query.md](changes-query.md)) and reads the topic again.
- What being the owner grants moves with it: handing the outcome on, the
  `wakes` notice, and organising the outcome beside its coordinator (see
  [Who organises an outcome](#who-organises-an-outcome)). The former owner
  keeps only what a member has, and what they have as a topic's creator.
- Result: `{workspace_id, owner_id, previous_owner_id, version}`.

## Views

- `opening` with `{opening_id}` returns `{instance_id, opening: {id,
  workspace_id, topic_id, revision, state, title, participants, body,
  attachments, publish_operation_id, message_id}, publish_receipt}`.
  `publish_receipt` is the recorded receipt of `publish_operation_id`, or
  `null`. Another actor's opening is `FORBIDDEN`.
- `openings` with optional `{workspace_id, cursor, limit}` lists this actor's
  open openings ordered by ID, with `{id, workspace_id, topic_id, revision,
  title, title_truncated}` and a 1024-byte title prefix, bounded by
  `summary_utf8_bytes`. With `workspace_id`, the actor must have access to
  it. `next_cursor` is the last returned ID or `null`.
- `workspace_members` with `{workspace_id, cursor, limit}` lists member actor
  IDs, kinds and names for anyone with workspace access, ordered by actor ID,
  as `{actor_id, kind, name, name_truncated, enabled}` with a 1024-byte name
  prefix, bounded by `summary_utf8_bytes`, with `relevant_versions: {workspace}`.
  A disabled member stays on the team but cannot be sent to.
  `next_cursor` is the last returned actor ID or `null`.
- `actors` with optional `{kind, cursor, limit}` lists the instance's enabled
  people and agents, ordered by ID, as `{id, kind, name, name_truncated}`
  with a 1024-byte name prefix, bounded by `summary_utf8_bytes`. Anyone in
  the instance may read it; `kind` is `human` or `agent`. It is the list a
  team or topic picker offers. The command that adds a name decides whether
  it may be added. `next_cursor` is the last returned ID or `null`.

## Earlier prepared openings

`topic.create_and_send` also accepts a destination `folder_id` in the
submission's frozen `opening` object. The send envelope still takes only
the `submission_id`. Placement and its receipt follow the same rules as
`opening.publish`. Existing records and their exact retries keep their
previous shape. New clients use `opening.save` and `opening.publish`.

## Operator tools

`bin/aim-next-admin` is a local operator program. It needs the same profile
binding as the server and is never exposed over HTTP.

- `migrate --db PATH --instance ID --binding PROFILE` upgrades the database
  to the current schema. It refuses to run while the authority's runner
  guard is held, takes `BEGIN IMMEDIATE`, verifies instance and binding,
  applies each registered step from the stored version to
  `SCHEMA_VERSION` in order, writes the new `schema_version`, advances the
  commit sequence and commits once. A failed schema step commits nothing. A database
  already at the current version needs no schema work. A newer or
  unknown version refuses. Reads and the server never migrate. Because older
  code accepts only its own version, a committed upgrade fences every older
  writer.
- After the schema check, a stopped `migrate` without `--to` selects WAL on
  a qualified SQLite runtime. The selection requires the verified
  [managed binding](tools.md#guarded-sqlite-runtime) containing the
  [WAL reset fix](https://sqlite.org/wal.html#the_wal_reset_bug). A version
  number alone does not qualify. Unqualified
  installations can still use DELETE databases and must never serve WAL.
  Stop the server and runner and verify a recovery backup before switching.
  The default migration holds the same authority and runner guards through
  the schema transaction and the subsequent journal selection. The admin
  command reports the confirmed journal mode. If selection is unconfirmed,
  keep the services stopped and retry. The schema may already be current.
  Use `migrate ... --journal-mode wal` to select WAL explicitly, or
  `migrate ... --journal-mode delete` on that same qualified runtime before
  rolling the executable back. These journal-only operations require the
  current schema and exclusive authority. They leave the schema, commit
  sequence and binding unchanged. Repeating the same selection confirms it.
  A fenced open checks the bound file identity and permissions just before
  and after SQLite opens it, again after setup, and checks the full binding
  inside the transaction. This includes views that record exposure to a
  message. These pathname checks cannot detect a file swapped out and
  restored entirely within SQLite's open call. Python does not expose that
  file descriptor. Keep the directory private and use the authority locks
  for every move, replacement, or activation.
  Never copy a running database by filename. Use the online backup API.
  A completed bundle contains a self-contained SQLite snapshot and media.
  A WAL header alone is valid. Reject unexpected SQLite sidecars.
- `migrate ... --to VERSION` moves to an earlier version through the same
  guard, transaction and checks, and is the rollback for a deployment. A
  step back runs only while the newer version holds no records the older
  one cannot keep: version 9 steps back to 8 only while `openings` has no
  row in any state, otherwise it refuses with `RECORDS_WOULD_BE_LOST`. The
  commit sequence advances on a step back too, so a backup taken before the
  upgrade stays older than the instance; rollback and backup activation are
  separate acts.
- `add-actor --profile PROFILE --id ID --kind KIND --name NAME` registers an
  enabled actor in one recorded transaction. An existing ID refuses.
- `record-release --profile PROFILE --record FILE` writes one release record
  from a JSON file ([releases.md](releases.md)) and returns
  `{instance_id, release, recorded}`; the same record again is
  `recorded: false`, a different one for a recorded commit or number is
  `RELEASE_EXISTS`, one naming an item an earlier record shipped is
  `ITEM_SHIPPED`, and a first record without a number is
  `RELEASE_NUMBER_REQUIRED`.
- Each prints one JSON object. Success is `{ok: true, ...}` with exit 0; a
  refusal is `{ok: false, error: {code, message, retryable}}` with exit 2, or
  75 when retryable, and 1 when the outcome is unconfirmed. `migrate` returns
  `{instance_id, from_version, schema_version, migrated}`. Its codes are
  `BINDING_MISMATCH` (the profile names another database or instance),
  `RUNNER_GUARD_HELD`, `INSTANCE_MISMATCH`, `AUTHORITY_CHANGED`,
  `SCHEMA_UNSUPPORTED`, `RECORDS_WOULD_BE_LOST`, `MIGRATION_FAILED`, and two retryable codes:
  `DATABASE_BUSY`, and `AUTHORITY_BUSY` while a recovery activation or
  cutover holds the authority. Each of these changed nothing. A storage
  error from the commit itself, other than busy, is unconfirmed (exit 1,
  code `UNCONFIRMED`), because SQLite can report one after its commit point;
  running `migrate` again is safe and reports `migrated: false` when the
  upgrade had landed. It reads the
  profile's binding without opening the store, because the store refuses an
  older schema. `add-actor` opens the profile's store at the current version;
  `KIND` is `human` or `agent`, `NAME` is non-blank text, and a used ID is
  `ACTOR_EXISTS`.
- New actor profiles use the existing `profile.write_profile`.

Take a backup with the recovery API before migrating. Recovery and backup
validation accept the current schema version only, so a backup taken before
an upgrade is activated by the code of its own version and then migrated.

## Client behavior

- Outcome pages list the person's unfinished openings in that outcome from
  the `openings` view. Any device can resume one.
- New topic and New outcome are one title line under their heading in the
  rail (in the outline of a topic or a Conversation, under the outcome's row
  or the Outcomes heading, from its pencil; docs/rails.md), and "Start a
  topic from this" is one title line in the Reader,
  filled from the message's first sentence: Return creates. A topic is one
  `opening.save` (title, and for a message its source, with its author as a
  participant) and one `opening.publish`; an outcome is one
  `workspace.create` with its title. An answer that never came keeps the
  exact request, and the next Return sends it again; a refusal is shown in
  plain words and the typed title stays. Escape closes a line and keeps what
  was typed in it; the Reader keeps each message's line, closed by Escape or
  by stepping to another message, until it starts a topic. A one-line create
  keeps no draft on the device (`web/quick-create.mjs`).
- A resumed opening (from an outcome's unfinished list) keeps the full page
  below. It preallocates opening and topic IDs and saves revision 1 on the
  first change, then saves on edits with the expected revision. The status
  shows Saving, Saved, or Not saved yet. The latest whole save wins. On a
  recorded `REVISION_CONFLICT` with a newer opening revision, the editor
  saves the current fields together against that revision with a fresh
  operation ID. After three consecutive stale saves, autosave waits for
  its usual timer. Publish and discard still require the saved revision
  and never retry on a newer one.
- Writing that Core has not acknowledged is kept on this device until a
  save is acknowledged. It is labelled as on this device only. Until Core
  has saved an opening, no page lists it, so leaving the page or closing it
  asks for a second choice.
- Send saves any pending writing, then stores the publish envelope on this
  device before dispatching it. A committed receipt opens the new topic. An
  unknown result keeps the envelope; Check reads the operation, and Send
  again re-sends the identical envelope. A recorded refusal shows its reason
  and returns to editing; the next Send uses a new operation ID. When Check
  finds no record and the envelope carries an authority the runtime has
  since replaced (a restore), Core can never accept it: the envelope is
  dropped and the opening returns to editing.
- If Send's own save finds the opening already published or discarded,
  Send stops there and dispatches no publish.
- Further writing after Send is a new opening or, once the topic exists,
  an ordinary reply.

The browser client (`web/opening.mjs`, `web/opening-view.mjs`,
`web/opening-store.mjs`) also does the following:

- The `opening` view answers `FORBIDDEN` both for an opening this actor has
  never saved and for one that is not theirs, because opening IDs belong to
  their actor. The client reads `FORBIDDEN` on its own link as "nothing
  saved yet" and starts at revision 0. Until the first save is
  acknowledged, the status reads Not saved yet.
- The device copy lives in its own IndexedDB database, `aim-next-openings`,
  keyed by instance, actor and opening. Each row records the revision its
  writing was based on. Before dispatch, the editor also keeps the exact
  pending save, including any new operation on a later revision. On load,
  it replays an unconfirmed save from the current authority with its original
  operation ID before saving newer writing. This also covers typing back to
  the previously saved text while a change is in flight. If the device
  cannot store the request, Web can still save online when it confirms
  there is no local row that could later replay old text. Background reads
  follow Core without scheduling another tab's device writing. Until the
  person edits, a tab can only resave the exact device row it recovered.
  Replacing that row and clearing acknowledged writing each compare the
  stored row in the same transaction, preserving newer writing in other tabs.
  If the opening is already
  published or discarded, the writing stays visible as leftover until the
  person removes it. Rows written before the lost save was kept omit it.
- A save whose answer was lost is re-sent with the same operation ID before
  any newer writing is saved. Nothing retries on its own; the next edit,
  Send, Discard or load sends the save again. When Send settles such a
  save, it then saves the newer writing before publishing.
- A first save refused with `REVISION_CONFLICT` while Core holds no opening
  for this ID means the link's topic identity is already used, as on a link
  from the retired prepared-opening flow. That is not a conflict: the page
  says the link can no longer start a topic, sends nothing more, and offers
  to move the writing to a new opening with fresh opening and topic IDs.
- A publish whose committed result names a different opening, topic or
  message is treated as unknown, and its envelope is kept.
- Images are attached with `media.begin` and then published through the
  upload route under the reserved publish operation ID. The opening stores
  only `{id}` references. The image bytes stay in page memory, so after a
  reload an unfinished image shows "Upload not finished" and must be
  removed and chosen again. Send or Cmd-Return during an upload shows
  “Sending…” and waits for all the images selected at that press. Editing
  the opening, changing participants or images, or leaving cancels that
  send. A failed upload must be retried or removed before sending.
- Discard asks for confirmation on the page, not in a browser dialog. A
  pending save is settled first. An opening Core never saved is discarded
  on the device alone, without a command.
- Outcome-creation forms are still listed per browser on the Outcomes page.
  Browser rows from the retired prepared-opening flow are skipped and never
  replayed.
