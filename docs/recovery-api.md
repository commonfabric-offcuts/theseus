# Internal backup and recovery API

`aim_next.recovery` exposes four explicit local operations. These are Core
internals for the lead-owned command/profile/service workflow. Nothing here
starts a runner, provisions a route, saves a profile, discovers an instance,
activates existing AIM, or acknowledges a delivery.

```python
from aim_next.recovery import backup, inspect, activate, activation_readback

bundle = backup(db_path, instance_id, expected_binding=binding,
                bundle_path="/private/existing-parent/new-bundle")
manifest = inspect(bundle["bundle_path"], expected_digest=bundle["bundle_digest"])
request = {
    "authority_path": binding["authority_path"],
    "authority_id": binding["authority_id"],
    "instance_id": instance_id,
    "expected_epoch": binding["authority_epoch"],
    "activation_id": caller_minted_canonical_lowercase_uuid,
    "mode": "normal",  # or explicit "original_unavailable"
    "bundle_path": bundle["bundle_path"],
    "bundle_digest": bundle["bundle_digest"],
    "candidate_path": "/private/existing-parent/new-candidate/data.sqlite3",
}
observation = activation_readback(request)
result = activate(request)
```

Paths are canonical absolute strings. The bundle directory and candidate's
containing directory must be new. Their parent directories already exist and are
owned by the current user at mode 0700. The candidate's own media directory is
`<candidate_path>.media`. Files are exclusive, no-follow, regular, single-link,
current-user-owned mode 0600. Control stays outside bundle/candidate roots at
`<authority_path>.activations`. No destination is adopted because it looks empty.
The inspected bundle's recorded authority spelling is the path pin. Case or
firmlink aliases of the same inode are not silently normalized: a differently
spelled request refuses before a new control root or claim is created. A bundle
itself recorded under an alias therefore needs that exact spelling. An existing
root header may name the same directory by another canonical spelling, but must
still identify the same inode and stable locks; a copy is never accepted.

A completed bundle has `data.sqlite3`, `media/`, and a final `manifest.json`.
The manifest records exact database bytes, fixed runtime/commit metadata and all
ready media, including private attachments. The manifest is capped at 16 MiB;
oversize fails rather than truncating. Inspection checks hashes and actual DB
metadata/media rows. Its SHA256 is a caller-pinned content identity, not a
signature against a malicious operator. Pending media bytes are not ready bytes.
A serving WAL can hold committed rows that have not reached the main file.
Use the backup writer for both online and stopped backups. Copy only
the verified, self-contained bundle. Inspection opens sealed snapshots with
`mode=ro&immutable=1` and rejects journal sidecars. Original availability and
live backup observations use ordinary read-only connections that see the WAL.
Candidate staging checkpoints before hashing and flushing the database.
A checkpoint blocked by a reader fails staging. Never remove a sidecar by hand.

The pre-merge and verified deploy writers request `release_copy=True` when
Live supports it. On Darwin the writer brackets the WAL read pin with private
clones of the published [WAL index](https://sqlite.org/walformat.html).
Both copies of the header must agree across the pin. Under that reader it
clones the database and WAL alongside the source. It bounds the private WAL
to the published commit frame, checks the generation and final frame, and
requires SQLite to recover and checkpoint exactly that many frames. A
writer can commit after the pin, even between the two clones. If the
index moves across the pin, cloning is unavailable or the frame boundary
cannot be established, the original read transaction supplies the online
copy. A DELETE source always uses the online API.

The reader releases its pin before streaming the sealed private image.
The writer checks the metadata and ready media there, hashes the bytes
as it copies, and removes its temporary directory on success or failure.
The stream and the release verifier's independent read of the destination
use `F_NOCACHE`. A `streamed` receipt selects `inspect_release` with the
exact manifest digest. It checks database and media hashes and rejects
sidecars without reopening the destination in SQLite. Recovery, restore
and general inspection retain the full SQLite checks.

The online API uses SQLite backup in 64-page steps. Deploy passes `bounded_copy=True`
while serving, giving either copy a 20-second deadline even when writes
restart it. Pre-merge and stopped backups can take longer while progressing.
All three allow 5 seconds of continuous contention and 20 seconds of
contention across the copy. A busy or locked callback, or a successful step
with a flat or rising remaining page count, starts a wait. A decrease from
the previous successful step ends the continuous wait. After a restart, time
spent re-copying pages still counts toward the cumulative limit until fewer
pages remain than on any previous pass. Each interval counts only once.
SQLite callbacks enforce these limits. The stream counts from before the
first index clone and checks after staging, capture, each write and sync.
A running system call must return before its deadline can be checked.
A completed copy needs no further
contention retries, but the online deadline still applies on the final step.

For a WAL source, all three paths read the commit identity in one read
transaction and keep that snapshot through capture or the last SQLite step. Writers
can commit during the copy without restarting it. Later commits stay on
the source. The reader releases its snapshot on success or failure. For
DELETE sources, writers can still commit between steps and restart the copy.
After copying, the writer switches the private snapshot to DELETE journaling
before it closes and publishes the bundle. The source keeps its journal mode.
The completed snapshot opens read-only from a read-only directory as a
single SQLite file.

A completed backup reports its bundle directory identity and the last
included `commit_seq` and `commit_id` as strings from the verified copy.
Compare both with the inspected manifest's `metadata` to confirm the restore
boundary. `snapshot_at_ms` records when the database copy finished, which can
be later than the last included commit. A streamed release also records
`pinned_at_ms` immediately before the first WAL metadata read. For these receipts, deploy measures
the online recovery gap from that pin through server stop, including the
stream. The pin must be an integer between zero and copy completion, inclusive.
SQLite fallback and older receipts use completion as before, even when a WAL
read transaction excluded later writes during the copy. A stopped retry has no online
gap. Streamed receipts report `pin_seconds` for the read transaction and
`stream_seconds` for the private transfer and sync. Both are included in the
existing online copy budget. The result also includes `copy_seconds`
for the database copy, `busy_callbacks` and `busy_seconds` for busy or locked steps,
and `stalled_steps` and `stall_seconds` for steps without new progress.
These measures stay outside the manifest. A timeout or busy error returns
retryable `DATABASE_BUSY` with the same measures and `bundle_path` in its
evidence. The exception text includes the measures for pre-merge diagnostics.
Busy failures and unsuccessful bounded attempts remove their partial bundle.

Ready backup media first try a Darwin copy-on-write clone from the verified
source descriptor, then fall back to the exclusive independent byte copy if
the clone is unavailable or fails. Both paths verify the size, hash and stable
source identity. Clones use distinct inodes with shared data blocks, so later
writes do not cross between source and bundle. A fallback copy uses `fsync` to
send its data to the destination drive. After all media copies, the backup's
database `F_FULLFSYNC` flushes the destination drive for the batch. The directory
and manifest flushes still protect publication of the complete bundle. Restore
uses independent byte copies with individual full flushes.
Initial source commits can continue, and any changed commit identity requires a
fresh backup before normal cutover.

Activation permanently binds the exact request to its UUID. Its reserved epoch
is `e-r-` plus the UUID's lowercase hex, disjoint from initial `e-` epochs. A
complete root header is flushed in a new sibling before root publication under
authority EX then runner EX. Existing roots are validated, never replaced.
Each ID exclusively creates its directory and stable lock; a complete request
marker follows lock flush. Partial IDs remain burned. `copied.json` identifies
the verified unstaged copy; it cannot authorize resumption. `staged.json` binds
the staged hash, metadata and retained file/directory identities. Staging
changes `metadata.authority_epoch` and fences the copied people-access records.
It ends open sessions, suspends passkeys and drops setup links and challenges.
The bundle, other records, operation fingerprints and receipts, commit pair
and old route pins are preserved. Everyone, including the operator, needs a
new setup link after recovery. Restarting the same database preserves its
authority epoch and valid sessions.

The per-ID lock spans preparation and cutover. Long copy/hash work holds no
authority EX or runner lock. The exclusive cutover does fixed metadata/identity
reads and checked publication only. Normal mode compares both commit sequence
and commit ID. Explicit unavailable mode still refuses a readable valid original,
even if its pair differs or its mode/link count was changed by an operator.
Only positively observed absence, a different owned regular inode, confirmed
corruption or different lineage can establish unavailable history and a gap.
Access denial (including mode 000), owner/type mismatch, unsupported schema,
runtime-observation failure, busy, interruption and cleanup uncertainty refuse
in both modes; inability to observe is not permission to discard history.
The original's schema version is checked alone before other metadata, in the
same read transaction. A missing or non-text version, or any older/newer version,
is uncertainty even when other metadata keys are missing or differently typed.
The version read returns at most 4097 bytes per value to Python. Once the current
version is established, the existing commit/lineage metadata checks still apply.
This intentionally differs from the candidate policy: our candidate must remain
private, single-link and correctly owned. Later normal recovery preserves an
earlier gap and carries forward confirmed complete history.

Only `activate` can return `durability_confirmed: true` with `binding` containing
`instance_id`, `db_path`, `authority_path`, `authority_id`, and `authority_epoch`.
The workflow may save/use that confirmed binding. A fresh cutover flushes every
candidate/control prerequisite and the temporary anchor before replacement,
then flushes the anchor directory and revalidates. Failure is never repaired by
republishing the predecessor. Every failure after anchor replacement is attempted,
including a typed identity check or close failure, is RECOVERY_UNCONFIRMED with
its cause retained. A matching current retry confirms the anchor and
parent with fresh full flush under SH, even with an active runner or absent old
DB/bundle; it does not enter EX bootstrap or compare to the old staged hash.
Live source/published-candidate observations permit size/time changes from normal
commits while retaining identity, private-file and binding/runtime checks. SQLite
online backup supplies a consistent snapshot. Immutable bundles and unpublished
candidates retain their stronger unchanged-facts and content-hash checks.
Before recovery replaces the anchor or relocation retires the source, the
sealed candidate's SQLite read and write versions must match the serving
journal mode. A stage prepared before a mode switch can therefore fail with
`CANDIDATE_INVALID`. Preserve that stage and rebuild from the verified bundle
or source under the serving runtime with a fresh ID and destination. Never
rewrite a sealed candidate to change its mode.

Readback never writes or flushes and never returns `binding`. Its statuses are
`not_started`, `preparation_incomplete`, `prepared`, `published_observed`, `stale`,
`request_mismatch`, `busy`, and `unconfirmed`. `published_observed` includes an
`observed_binding` with `durability_confirmed: false`. This is not authority to
save a profile or start dispatch. Partial staging refuses; the operator preserves
the artifacts and selects a fresh UUID and path. No root/claim/candidate/bundle
garbage collection or automatic repair is included. A completed matching retry
after a later activation is stale; changed inputs under the old ID refuse.
KeyboardInterrupt during readback propagates after owned-lock cleanup, rather
than becoming an ordinary observation. Mutating operations retain uncertainty
semantics; cancellation does not imply that nothing was written.

`RecoveryError` has `code`, `retryable`, and `evidence` (exact selected paths and
phase timings where available). Busy outcomes are bounded, not evidence of a
dead owner. Fixed mismatch/refusal codes describe known observations;
`RECOVERY_UNCONFIRMED` and `BACKUP_UNCONFIRMED` preserve uncertain outcomes.
Callers retain the full request and inspect before choosing a new attempt.
Never delete a candidate because a return or subsequent profile save failed.

Durability here requires checked Darwin `F_FULLFSYNC`, including directories.
A fallback media copy's `fsync` is followed by the batch's checked full flush.
The allocated probe showed syscall support on device 16777229. Injection and
process-exit tests establish ordering and
reconciliation, not physical power-loss survival or drive firmware behavior.
Ordinary initial-authority/media/profile durability code is unchanged. Same-user
writers that ignore the stable claim lock and hostile replacement/corruption
after verification remain outside the cooperative ownership guarantee.

Returned `timings_seconds` separates copy, verification, staging, fence
acquisition/validation, fence hold, publication and actual full-flush syscall
time. Flush time is nested in the other phases, so these are not additive.
Test collection, setup, execution, teardown and reporting are recorded separately
by the proof runner. No fixed real-time storage/fence duration is promised.
