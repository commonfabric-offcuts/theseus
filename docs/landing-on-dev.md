# Landing on Dev

## Ordinary changes

1. Build-master reads Dev's live release and the pipeline item through the
   supplied bound CLI. Work in a separate checkout based on that release.
   Keep the exact source commit, tree, scoped check results and receipts. Freeze
   the source on the piece and ask auditor to review it. A changed source needs
   review of the new exact head before landing.
2. Use `tools/landing/new_folder.sh ITEM` from the seat's checkout with its
   supplied Dev configuration. Fill the landing specification with the item,
   piece, review, approved head, pull request and release details. Prepare the
   release dossier and card before landing. Use `carry_ordinary.sh ITEM` for the
   landing checkout. Verify its source and tree against the approved head and
   the actual live predecessor. With the exact head approved in the pipeline,
   carry also compares the whole Node suite under the lane lock. Its receipts
   are in the landing folder's `comparisons` directory. The piece's ordinary
   landing-path reading keeps the result, carry and live base. To prepare the
   carry before approval, run carry again after approval. It verifies and
   reuses the saved carry for the same source and live base.
   A current ordinary pass on the Audit-approved head gives Build a Tell
   with the detached command. Use it while the offer is current.
3. Start the detached landing below. The worker runs
   `tools/landing/land_ordinary.sh ITEM CARRY_WORKTREE`. The machine acquires the
   landing lock and waits for existing test runs to end. It checks the
   inputs, checks the whole Node comparison with live, and runs the required
   viewport checks on the exact clean carry before the final preflight. The
   viewport phase runs the complete 390 × 844 WebKit phone-pan check with
   the guard disabled for measurement and the desktop Chrome for Testing
   window-fit check. The attempt keeps both native reports and logs, the
   measured surfaces and elapsed time, and a receipt bound to the carry
   commit and tree. If a browser is unavailable, any required surface is
   missing, or either check fails, the landing stops before merge. A
   diagnostic `--only` run cannot satisfy the phase. When adding a main
   page or sheet, include it in the native phone-pan surface list. The
   required checks target two minutes and thirty seconds together.
   Set optional `viewport_chrome`, `viewport_playwright`, and
   `viewport_webkit_browsers` paths in the landing configuration when
   the machine uses a separate browser installation. The existing
   release-check browser defaults apply when these paths are omitted.
   The final ordinary preflight checks the
   offer against the current reading and holds. A changed live base needs a new carry and
   comparison. Development checks enter through
   `tools/lane_lock.py run --label LABEL -- COMMAND`.
   Immediately before a deploy that restarts the runner, the kit waits up
   to 120 seconds for other hosted seats' turns to finish. It uses the
   configured landing seat and the turn identities in the runner log.
   A handed start or steer identifies an open turn. An end closes that
   exact turn, and a late steer leaves it closed.
   A dispatch from an older runner whose log cannot identify its seat
   still counts toward the wait.
   The Node comparison can reuse a complete result for each side when its
   clean source tree, Node executable path and version, and suite command
   match. It records the source of each reused result and runs a fresh suite
   when a matching result is unavailable. Both paths use the same comparison
   and current execution changes from the landing specification. Saved test
   results in seat scratch follow the three-day evidence retention window.
   The comparison sets an explicit environment for the child suite and
   records it with the command. It resolves Node from the caller's PATH and
   omits the current Codex home's per-session macOS shim directory from the
   suite PATH. The remaining PATH entries stay in order and still bind the
   result. A diagnostic invocation of
   `node_suite_check.sh` can set `--inherit-env` after the specification
   argument to use test selectors. Diagnostic results always run fresh
   and stay out of the landing cache.
4. Verify the bound health and release records, the live commit and the
   changed surface. Preserve the attempt's commands, outputs and exit receipts.
   If deployment succeeded and publication failed, resume with
   `tools/landing/publish.sh ITEM ATTEMPT`.

### Release Node worker (2135)

Offloading is disabled. The build Mac still runs both sides, and
`binding.txt` names the executing host and the source of each result. No
setting in a release specification, source checkout or environment selects
a worker. A local cache hit reuses only a local result. Diagnostic runs
always stay local.

The guarded worker code covers a clean release cache miss only. The
build Mac sends an explicit pack of the source commit and its complete
tree, plus the pinned historical fixture commit and tree. It sends no
local configuration or refs. The receiver verifies the pack, reconstitutes
both roots and checks that rebuilding the index gives the requested tree.
It checks the exact test list, the reporter arguments and the pinned tool
and policy identities before launch. The build Mac independently verifies
the returned binding and the complete TAP, case events, exit, counts, file
hashes, case digest and normalized failure causes. The three original gate
comparisons always run here. Worker output never enters the local cache.

A busy or unreachable worker, owner activity, unreadable idle time, a hold,
insufficient disk, a deadline without evidence or a failed preflight
returns the job to the build Mac. A clean tree with symlinks or a source
pack over 256 MiB also runs locally. Pin the receiver protocol in both
profiles and bump it for incompatible changes. A version mismatch or an
unknown request extension prevents launch and selects the local run.

The worker attempt has a 120-second
deadline. SSH checks a silent connection every five seconds and gives up
after three unanswered probes. Only a busy slot warrants trying the worker
again for the second tree. A partial result, incorrect binding,
invalid receipt or surviving descendant stops the comparison. Keep the
request and reply in the attempt folder for diagnosis.

#### Requirements before activation

The host supervisor and profiles are deliberately absent. The second Mac
must provide an independently reviewed environment for each job. Its
supervisor must restrict filesystem access and private loopback to that
job, deny other services and outside connections, and enforce a hard disk
quota. It must protect the runner's TAP, reporter destination, exit and
receipt against the test children. It must stop the entire job, including
detached descendants, on cancellation or disconnection. It must verify
these limits for every run. The existing shared preview environment
cannot meet this contract.

Keep verified worker results in a separate cache before enabling this path.
Key it by the existing suite binding plus the host identity, pinned tools and
isolation policy. Recheck the saved receipt and its source before reuse so
a landing can reuse the preflight result without repeating the suite.
Confirm differences involving a worker locally before deciding the gate.
When the two sides ran on different Macs, repeat the worker side on the
build Mac even if the failures appear to match.

The unchanged suite must retain access to the system Python lookup cache
inside the isolated job. The earlier sandbox trial added 54 failures without
that access. Resolve this in the supervisor or obtain separate approval for
a change to the release command.

Keep the worker unavailable until Tony Hands and Audit verify the boundary,
including denial probes, interruption by input, connection loss and low
disk. Compare full captures from multiple distinct releases with the
unchanged release invocation and `compare_shadows`. The earlier advisory
preload and reporter redirection do not qualify. Only Tony Hands provisions
the dedicated forced-command key and pinned host identity. Activation
requires a separate judged change to the trusted profiles.

### Ordinary carries with an archive conflict

When `web/startup-modules.json.gz` is the sole conflict, the carry tool
regenerates it from the merged Git blobs with the live predecessor's pinned
bundler and runs `bundle.mjs --check`. It compares every other path with
Git's merge of the approved source and Live. The `startup_archive` receipt
in `SPEC.json` records the approved head, live base, carry, pinned bundler
tree, module digest and archive SHA-256. The landing and publication verifier
recheck that receipt against the exact commits and rerun the bundle check.
The carry saves a staged receipt before pushing so an interrupted push can
resume the same commit. An ordinary group comparison retains the receipts
of its individual generated archive carries for publication verification.

The original Audit verdict and the usual Node comparison authorize this
carry. A source conflict or a failed bundle check stops automatic carry
preparation and follows the existing review path. An explicit `RESOLVER`
continues to select manual resolution.

### Ordinary groups

When two independent ordinary items are both approved, prepare each carry
with `carry_ordinary.sh ITEM APPROVED_HEAD LIVE BRANCH [PR] --prepare-only`.
This records the landing path and leaves the Node comparison for the group.
Create their group
folder with `tools/landing/new_folder.sh FIRST-SECOND`. In its specification,
keep the two numbers and source piece IDs in the same order. Set `piece`
to the first source piece and fill in the landing topic, release number, PR,
title, file count, live base, candidate and tree. Merge the two exact carries
in that order. If the startup archive is the sole conflict, run the following
command from the in-progress group merge checkout before committing that merge.

```sh
/usr/bin/python3 -I /path/to/landing-kit/startup_archive_carry.py prepare-group FIRST_CARRY SECOND_CARRY LIVE
```

The command regenerates and stages the archive with the bundler pinned by
Live. All other paths must match Git's merge. The sealed group comparison
records `group_startup_archive` with the archive and module digests, the
bundler tree, the ordered carries, the live base, and the compared commit and
tree. Admission and publication both check the packed contents with the
pinned bundler and bind the digest of the committed archive. A source
conflict or mismatched packed contents stops the group. Prepare one release dossier for
the group, one card per item, and a merge body with both Pipeline numbers.

Run the group command directly.

```sh
/usr/bin/python3 -I tools/landing/release_group.py compare FOLDER RECEIPTS --fallback-at-ms TIME --with-sources
```

It admits the two source comparisons to separate lane slots, then
admits the combined comparison after both sources pass. The individual
checks still record their ordinary results and offers. The landing folder
keeps a timing receipt with the start and finish of each comparison and the
digest of the combined check. A failed source names the item
and stops the group before the combined comparison. A failure that appears
only in the combined tree keeps the two passing source receipts and the
combined failure for those two items.

When the individual comparisons were already recorded, `compare` without
`--with-sources` checks only the group and runs through lane admission.
In either case the approved sources must still be current to record a group.
The owner or coordinator selects the
group on Next release. Run `tools/landing/release_group.py offer FOLDER` to
publish the bound detached command. The ordinary worker repeats the checks
for the chosen group. It waits for any known runner boundary before asking
Core to admit the exact group to merge. A missed cutoff at that decision
leaves the release branch on the predecessor and the ready fix available.
Once GitHub merges under that admission, the worker transfers both approvals
and continues through Checks even if the cutoff passes. The final merge
trailer must list the approved items in group order. Both landing and deploy
check the source claims before that trailer and keep the approved order in
the release record. Update the landing kit and installed release guard
together before the next group. Group preflight checks that the installed
guard supports approved group ordering before it admits a merge.

Restart the same detached command if the worker was interrupted. When
GitHub already merged it, the worker checks that merge's parents and tree
against the admitted offer. If GitHub confirms the PR is unmerged and the
remote branch still names the predecessor, the worker clears a pending
admission and checks the cutoff again. It uses an existing Combine or Checks entry when it
still holds both source approvals. When the bound release already records
the verified deploy, the worker checks the live and remote tips and resumes
publication from the original attempt. A deploy that started with no matching
verified record stops there for receipt inspection.

If a merged group stopped before Combine and Build Master preserved the merge
on a remote archive branch and restored the release branch to the verified
Live predecessor, clear the reservation from the landing seat that admitted it.
Run `/usr/bin/python3 -I tools/landing/release_group.py recover-restored FOLDER --archive-ref refs/heads/ARCHIVE`
from the landing checkout. The command takes the landing lock, verifies the
exact pull request, merge parents and tree, both remote refs, and both pieces
still in Wait. It saves the evidence and clears the matching reservation.
The original merge stays on the archive branch and both pieces stay in Wait.
If the response is interrupted, rerun the same command to settle its saved
operation.

## Released work copies

Ordinary publication runs a read-only verification after the release dossier
and Cards entries read back. For a judged release, use
`bash tools/landing/publish.sh ITEM LANDING_FOLDER --judged` after the deploy
has verified Live and the dossier and card drafts are ready. Retrying either
publication uses the saved board operations. The publication marker records
the completed posting and seat hook before verification or cleanup. A retry
after that marker resumes verification and cleanup without rerunning the hook.

The publication attempt saves `RELEASE-VERIFICATION.json` with the bound release,
the actual Git tree, and the approved ancestors. It reconstructs an ordinary
group's tree from both approved sources. On current Live it checks the release
ref, clean checkout, runner Health, the served page's build stamp, and every
versioned asset including startup modules. It records the static schedule
activation findings from the released source. A later retry of an older
publication uses the original deployment health receipt and identifies it as
historical evidence.

For one item carried onto Live, verification checks the carry’s parents in
order (approved head, Live predecessor) and the publication’s parents in
order (Live predecessor, carry). The published tree must equal the carry
tree. A clean merge must reproduce that tree. If Git reports a conflict,
the deployment’s train must identify a public Audit ship verdict for that
exact carry in the item’s topic. For a judged train, use `judgment.audit`.
For an ordinary train, include the full resolution message ID in `review`
alongside the original review ID if needed. The verifier checks the release
freeze and the approved review round. The reviewer must still hold Audit
and be independent of the builders and landing operator. For both train
kinds, the cited Ship must be the last independent Audit decision for
that item and round on either the frozen head or the carry, up to and
including deployment. The verifier refuses later edits to the cited verdict
and records the message ID, revision and carry under `resolution` before
cleanup. Startup archive receipts retain their separate verification path.

Set `cleanup_root` to the build-master seat’s work directory. In each
`SPEC.json`, declare the seat’s own source and control checkout paths with
their checkout evidence in `cleanup.worktrees`. While setting up the landing,
run `/usr/bin/python3 -I tools/landing/cleanup_released_work.py --describe-copy PATH`
for each copy and put the resulting JSON object in the list. Use a path
relative to the seat’s work directory. The entry binds the path, head, Git
ref and directory identity; a detached checkout has a null ref. Keep this
initial record when retrying a landing. Entries from older specifications
with only a path and head stay in the retained-work list when the copy is
still present. List separate evidence directories in `cleanup.evidence`.
The ordinary attempt and judged landing folder record the carry checkout’s
path, head, ref and directory identity. Publication removes that
copy after verification, including on a publication retry, while the
recorded checkout still matches. Both removal paths retain a checkout when
another unshipped landing has a legacy declaration at its path or a carry
receipt that identifies the same checkout.

The final publication step matches the saved verification to the bound
release record. It removes declared clean checkouts and compacts the verified
release's attempt and rehearsal directories to small receipts. It keeps files
still needed by a publication retry and records any active evidence it could
not retire. Legacy evidence without the stronger verification receipt still
follows the older-deployment archive window.

Set `backup_root` in the coordinator’s `deploy-trains.json` to put both
pre-merge and pre-deploy bundles on the same SSD. The configured parent
directory must already exist. The writers create the private backup directory
if needed. A missing mount under `/Volumes` stops the landing with
`SSD not attached` before it writes a backup, merges, or stops Live.
Keep existing backup receipts and bundles at their recorded absolute paths.
To inspect or make a recovery copy, use the bundle path and digest saved in
`deploy/04-backup.json` or `BACKUP-VERIFIED.json`. A code-only rollback uses
the existing database after checking predecessor and schema compatibility.

After verifying publication, cleanup removes the pre-merge bundle named by the
landing. It keeps the two newest receipt-backed pre-deploy bundles in the
configured backup directory, verified against their manifests and ordered by
release number. The legacy `instance/backups` layout continues to keep one
verified rollback in this pass. Superseded verified bundles go under
`release-backups/` on `archive_root`, where their checksummed copies expire
after 24 hours. If the archive is unavailable, those bundles stay in place.
Without an archive setting, the pass removes superseded verified bundles.
Unverified and in-use bundles stay available.
Direct deploys using a configured backup directory defer SSD retention and
record that verified publication receipts are required. The publication pass
uses those receipts to establish release order and verify the replacement
bundles before retiring any older SSD backup.

Both backup entry points report free space on the database volume and the
backup volume. Below 50 GB projected free on the database volume, or when a
bundle cannot fit, the guard retires eligible released work and measures again.
It warns below 47 GB projected free on the database volume and refuses below
40 GB or when the bundle still cannot fit. It charges the bundle’s estimated
bytes to the destination volume. Landing preflight and pre-merge use the same
volume checks and floor without running cleanup.

After a source freeze is accepted, the CLI records the hosted checkout and
Git ref for that piece. Pass `--work-copy PATH` to register
a separate control checkout and `--keep-evidence PATH` to mark a separate
evidence directory for archiving. These paths must be in the same seat's work
folder. The kit reads these records after a verified release and confirms the
piece, bound lane, freeze, and deployment before removing a clean registered
worktree. It lists retained paths by seat. Marked evidence from older
deployments follows the archive and retention window above. Evidence
directories containing a Git checkout stay with the seat.

Set `archive_root` to this instance's directory on the optional archive drive. Under
`/Volumes` the kit checks the mount before creating the destination.
When configured, the kit moves expired declared evidence and recognized landing
attempt and real-data evidence only after the archived copy and SHA-256 manifest
read back. It also checks immediate evidence siblings of the landing directory
inside `cleanup_root`. It treats a standalone item number in a folder name as
an item reference only when the folder has a Node comparison binding and both
carry and live test receipts, stored directly or under `receipts/`. Every
named item needs a verified release older than the newest two, and the folder
must have been quiet for an hour. Declare other evidence in `cleanup.evidence`.
Scratch, carry, unrelated folders and
registered worktrees stay in place. An unavailable drive leaves the evidence
in place. The cleanup receipt lists any folder whose archive failed to verify,
and cleanup continues with the other folders. Retire the old verify and
evidence-move scripts after checking the landing kit’s receipts in use.

Local lane runs, whole Node comparisons and direct release Checks use an owned
temporary directory under the account’s home, where wake replay can launch its
stand-in through the normal executable checks. Landing comparisons use the
instance selected in the landing config even when the caller leaves
`THESEUS_INSTANCE` unset.
The landing kit sweeps only this instance’s marked directory after publication,
leaving recent or open paths in place. The receipt names removed paths and
records available bytes before and after the sweep. Other applications’ temp
files and unmarked bare fetches stay outside the sweep.

After verifying publication, Build Master saves the completed landing and
publication receipts under `landing-receipts/<release>/<item>/` in the seat’s
work directory, before starting the next landing. For both landing kinds,
keep `DEPLOY-END.json`, `RELEASE-VERIFICATION.json` and the bound release record.

- For an ordinary landing, copy `binding.txt`, `phases.txt` and each top-level
  `*.cmd`, `*.out` and `*.exit` file from the completed attempt. From the
  completed publication, copy its `phases.txt`, command, output and exit
  receipts, and `published-release` marker. Keep the original landing and
  publication subdirectory names so their phase files stay distinct.
- For a judged landing, keep the detached worker’s log and exit receipt and
  `JUDGED-PREFLIGHT.json`. After publishing, save bound readbacks of the
  release dossier in the Releases topic and of the matching release card
  entry in the Cards Notebook.

Keep the most recent ten verified releases in this archive. Leave it outside
cleanup declarations and the disposable attempt folders.

The seat’s `.released-work.jsonl` records free bytes and registered worktree
counts after each cleanup. The kit measures available bytes on the landing
volume with `df` before and after cleanup. Measurements shows the signed
difference as `disk-freed` for that release. Resuming publication reuses the
recorded pair of readings. Inspect the retained paths when a checkout has
changed or its piece could not be verified.

## Start a detached landing

Use the launcher from the seat's checkout with the same Dev configuration.

```sh
/usr/bin/python3 -I tools/landing/land_detached.py /absolute/path/to/ITEM-land
```

The launcher prints the worker PID and the paths to its log and exit receipt.
The worker starts in a separate session and waits for PID 1 to adopt it.
Every landing checks for that worker before merge and again before the
pre-deploy visibility check. A preflight can report `keep` even when the
visibility check needs to restart a resumed supervisor, and the deploy can
choose `restart` when it reads the policy again. Read-only preflight can
report the policy from an attached process. Both ordinary and judged
landings take the landing lock.

Keep independent Build work moving while the landing worker runs. Run any
step that needs the landing lock through lane admission. Before starting
another landing, confirm that the exit receipt, Live release record and
runner health agree. On a redone turn, read the existing worker's
`landing-*.log` and `.exit` receipt before starting another attempt.

The fresh-backup rehearsal checks a stack position on the newest dossier
root the landing seat can read. `rehearsal_topic` limits that search to one
topic. The rehearsal fails with a specific reason if it finds no readable root.
The disposable copy gets its own authority before it can serve. Copied sessions
end, passkeys are suspended, and setup links and challenges are removed before
the migration baseline is measured. Rehearsal evidence reports counts and
fingerprints. The verified backup remains available for recovery.
Use the landing kit version that includes the people fence when rehearsing a
release with passkey records. The kit can fence the copy before either the
predecessor or candidate starts.

To make a separate Dev instance, use `aim-next-admin dev-copy --bundle /absolute/backup
--bundle-digest SHA256 --destination /absolute/new-copy` with a verified bundle
and a new directory under a private parent. The returned binding belongs to the
copy. People need new setup links for that instance.
If the copy is interrupted or reports an unconfirmed result, retain that
directory for inspection and use a fresh destination for the next attempt.

## GitHub Checks

- Keep draft and stacked PRs on scoped checks. Push drafts with `[skip ci]`
  or the equivalent. Run full GitHub Checks only on a ready, unstacked PR
  for a schema step or immediately before build-master freezes its exact head.
- Before starting a schema step's full run, run these locally on both the
  candidate and the Dev control tree: the schema test fixtures, every Python
  test that exercises a migration (old steps included, not only the new
  step's own tests), and each browser case that differed between the two
  sides of the previous schema step's comparison. Also compare the act
  ledger on the two trees with `tools/acts_anchors.py REPO CONTROL
  CANDIDATE`, which names every quoted line the candidate lost. Start the
  GitHub pair only when the candidate fails nothing that the control passes
  and has lost no quoted line.
- For a schema step, start Full Checks for the candidate and the comparison
  run for the exact Dev control revision at the same time. Keep both runs
  with the candidate's evidence.

### Waking Build Master after Checks

When launching or taking over a pending release, record each in-flight GitHub
Actions run with Build Master's bound CLI. Use the numeric run ID and the
exact 40-character head SHA from GitHub. Register the candidate and its
control separately, including before an advisory comparison with `--poll`.

```sh
aim-next watch-checks first-steps RUN --repo OWNER/NAME --head FULL_SHA --timeout 7200
```

For a guarded wait on an individual check run, use its ID and add
`--check-run`. Confirm the watch receipt before leaving. A PR number, a
cover update or an artifact comparison alone does not register a watch.
For a new workflow attempt under the same ID, pass `--attempt N` with its
GitHub attempt number after the previous wake. Each distinct conclusion
for that run wakes the seat once. A single wake can list up to 16 completed
runs, including alongside a restart notice. Verify each listed run, attempt,
head and conclusion. Core frees only the slots in the confirmed handoff.
An interrupted start retains its results for retry or reconciliation. Later
results and pending watches keep their own slots and deadlines. The runner
needs read access to the repository through its GitHub CLI.
It retries incomplete and failed reads after 30 seconds and keeps the
original deadline across restarts. Repeating the same registration is safe.
When the coordinator changes, the new coordinator must register the same
run and head to take over the remaining wait. An outstanding native start
for the former coordinator must settle first.

On wake, verify the run, head, conclusion and required evidence on GitHub
before proceeding. A timeout reports the end of the wait and leaves the
GitHub job intact. The independent host idle watch remains in place.

## Schema changes

Use the judged path. Rehearse the migration up and back down on a disposable
copy of the verified backup. In addition to the auditor's judged review,
proceed only when the rehearsal confirms all three checks.

- After rollback, every table's row count matches its count in the backup.
- Measured stop-to-ready downtime is under one minute.
- The migration deletes or rewrites nothing in existing tables.

Report the row counts and downtime in the release post. If any check fails,
stop the change and report the failure so tony-hands can reach Tony.

Set `kind` to `judged-first` in `SPEC.json` and give its `judgment` the
`producer_runs` and `verdict_checks` GitHub ID lists and the `audit` message ID.
The launcher builds the proposed merge, checks that the completed GitHub
records belong to the audited head, and passes their IDs to the installed
deploy guard. The guard applies its producer and protected Verdict requirements.
Run `land.py FOLDER --preflight` to check admission before merging. A successful
check writes `JUDGED-PREFLIGHT.json` in the landing folder. The deploy's `--train` and judgment fields are described in
[the deploy reference](tools.md#deploy-toolsdeploypy).

For a direct judged PR, the launcher authenticates the open PR, producer run
and protected Verdict again before each merge attempt, even with no approved
work waiting. It saves their responses in `PREMERGE-<sha256>.json` beside
`TRAIN.json`. It adds a `Theseus-Premerge` trailer to a generated copy of the
merge body and keeps every attempt's file. The actual merge commit identifies
the winning file. Leave the original `MERGE-BODY.txt` unchanged.

To resume deployment from a new folder, copy `TRAIN.json` and the matching
`PREMERGE-<sha256>.json` together. Each admission rereads the file and GitHub.
Only when both live PR association lists are explicitly empty after merge can
the saved associations supply that link. A missing record, changed attempt or
disagreement with the merged PR stops deployment. The release records the
file and individual response digests in `measurements.train.admission.premerge`.
Dev failures remain recorded as failures. Ordinary and protected lookahead
landings keep their existing evidence paths.

## Check admission before full CI

Run the landing kit's admission preflight before every full candidate run
and again at landing. Give it the full proposed merge commit, including its
planned `Pipeline:` trailer, from a checkout that already has the Git objects.
The proposed merge must use the predecessor as its first parent and the
source parent's tree.

```sh
/usr/bin/python3 -I -B tools/landing/admission_preflight.py "$PROPOSED_MERGE" \
  --item "$ITEM" --guard "$GUARD_MANIFEST" --config "$DEPLOY_CONFIG" --repo "$CARRY_CHECKOUT"
```

Use the selected installed guard's JSON manifest and the same deploy config
used at landing. Repeat `--item` for each planned item on the merge itself.
For lookahead, also pass `--predecessor "$PREDICTED_COMMIT" --predecessor-tree "$PREDICTED_TREE"`.
The predicted predecessor must descend from current live. The command compares
with live when the lookahead arguments are omitted.

Save the output with the run. It reports the commit and tree on each side,
the range's Pipeline trailers, the guard's count, and the current approval
snapshot and waiting items. For bundles and waiting-item exceptions, it
checks the frozen sources against the proposed range. It reports the first
admission refusal without completed evidence and says when the guard would consult the protected
Verdict. The lookahead report uses the pipeline as observed now. At landing,
use the current live predecessor and run the existing final landing checks
with completed evidence and current approvals.

To save the reading with a piece, use the landing kit's
`landing_path_reading.py record PIECE PROPOSED_MERGE --repo CARRY_CHECKOUT --item ITEM`
in the landing seat's configured environment. It reads the piece's observation,
runs `admission_preflight.py` with the selected installed guard, and records that
report on the same observation. A refused report is saved as uncertain with its
reason. The writer keeps the request and receipt with the landing work so a
lost answer can be reconciled by operation ID.

After a successful deploy, the landing kit rereads the proposals still visible
on piece records against live, independently of dossier and card publication.
The landing folder keeps the refresh receipt in `LANDING-PATH-REFRESH.json`.
If a proposal names the earlier predecessor, the
preflight reports the refused premise. Record a new proposed merge when its
carry is ready. The reading is descriptive and the landing guard still governs
admission.

### Protected lookahead on Dev

One frozen candidate can get full Checks ahead of the current Dev landing.
Its freeze records the predicted predecessor tree and schema, the candidate
tree, the item numbers and exact approved sources, and the effective changes.
The comparison binds the producer and control run numbers, attempts, and
the inputs that determine which checks run. An existing authenticated run can
be the control when its tested tree and comparison inputs match.

Use `--freeze-lookahead` with the proposed predecessor commit and tree in
the admission preflight to collect the Dev source and approval facts for a
judged candidate. Put that predecessor on `release/first-01-lookahead`.
Run Checks on a pull request against that ref. When Checks completes, dispatch
the protected Verdict workflow from the default branch with the producer run,
attempt, source head and the report's `freeze_input` object. The workflow authenticates
the run, verifies the proposed merge object and its Pipeline trailers, and keeps
the comparison inputs in its artifact.

Once the predecessor is live, run `--verify-lookahead REPORT` against the
proposed landing merge. Dispatch Dev Lookahead Verdict from the default branch
with the protected freeze run and artifact IDs and the PR on `release/first-01`.
The controller rebuilds against the current Dev ref, authenticates the
retained comparison, and publishes `Verdict for release/first-01` with the
approval records from the protected freeze. The installed Dev guard identifies
an early Verdict from the authenticated GitHub controller for each retained
Verdict. Early evidence requires exactly one producer and one Verdict, and
requires its protected archive even for a single judged item. It uses its
existing bound pipeline read at deployment to verify the recorded approvals.
It refuses a replaced or withdrawn approval even if GitHub still displays a
successful Verdict for the earlier freeze.
Download the refreshed artifact and supply `lookahead` in the judged landing
specification with its artifact ID and an archive object containing the absolute
ZIP path and SHA-256. The installed guard independently verifies the artifact
and compares the current approvals, predecessor and rebuilt candidate with the
protected record. Both trees, the predecessor schema, approved sources, effective
changes, proposed merge item numbers and check inputs must match. The generated
merge commit can have a different ID. A changed input, including a change to
the protected comparison code, requires a fresh verification run. If the controller branch moves after
refresh, refresh again before using its Verdict.

The Dev lookahead path has its own branch binding. Production keeps its
existing approved refs and Verdict path. The disposable pilot exercises
both the matching rebuild and a changed predecessor, and records completion
and landing times, runner load, and disk use.

## When the machine stops

The machine retries GitHub reads that hit HTTP 502, HTTP 504, or a connection
reset after delays of 5, 15, and 30 seconds. After a merge error it reads the
pull request again. A recorded merge continues to deployment once its parents
and tree match the landing. A transient error allows one more merge attempt
when the request is still open at the approved head and expected base. The
machine rechecks the bound piece, stage, and approved candidate just before
that retry.

A missing or changed input, wrong binding, stale review, disallowed path
or inconsistent live base stops the run. The whole Node comparison stops for
a new failure, a changed failure cause or a formerly passing case that ceased
running without a recorded execution change. The machine also stops when a
required command fails or its completion receipt is absent. Read the exact
phase and exit receipt before correcting the cause. If a later phase fails,
read the live and publication records to identify the point from which to
resume. Keep the original attempt intact.

When a candidate is held after merge, compare the recorded held commit with
the GitHub release tip and the verified Live release with the local Live
checkout. Preserve the held commit under its own remote ref and read it back.
Restore the release branch to verified Live with a lease on the exact held
tip. If either tip has moved, stop the restore and read the new state. Return
the corrected item through exact-head review and the release gates
for its classification.

## Production-scale rehearsal

Build the synthetic fixture using a checkout at the source schema. Set
`SCRATCH` to the seat's configured landing scratch directory. The default
shape has 30,000 messages across 181 topics, 14,800 Notebook pages with
multiple cards, and about 45,000 search documents. The fixture ledger records
its seed, counts and body-length profile.

```sh
/usr/bin/python3 -B tools/scale_1250.py production --out "$SCRATCH/production-scale-$FROM"
/usr/bin/python3 -I -B tools/landing/scale_rehearsal.py \
  "$SCRATCH/production-scale-$FROM" "$SCRATCH/scale-review-$ITEM" \
  --rehearse "$CANDIDATE" --from-version "$FROM" --to-version "$TO" --require-production
```

Run the commands through the landing lane. Use a fresh output directory
for each attempt. Report the upgrade and rollback timings, table counts and
any changed table from `RESULT.json` in Review. The judged landing reruns
the scale rehearsal before merging a schema change. It also rehearses the
verified backup copy and times the disposable server stop, fresh backup,
fast-forward, migration and startup as one interval. Both rehearsals compare
original row values and observe row writes during the migration. They also
refuse a replacement of a populated original table, even when its values
match. A schema default can appear without a write to existing rows.

To time search and posts on the same history, run
`tools/scale_1250.py search --fixture FIXTURE --out OUT`. The benchmark
writes its posts on a disposable copy and keeps the measurements in
`search.json`. Other scoped checks can use the fixture's usual bound
Core views or the scale tool's `diagnose` mode.
