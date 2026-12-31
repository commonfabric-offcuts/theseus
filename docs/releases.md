# Release records

Theseus keeps a record of each release: which commit a deploy put live, when,
which pipeline items it shipped, and the release check's measurements. The
record is the instance's own fact about itself. The pipeline page reads it to
mark items shipped, and the Measurements page (item 12) can be filled from it.

[Landing on Dev](landing-on-dev.md) describes the release paths and their checks.
Opening or merging a PR is not verified live: read the record and runtime and
verify the changed surface. Broad judgment may still be pending, as recorded
below; the separate landing timestamps and measures do not change this schema.

## Naming the items a change ships

The person or agent merging a change is the only one who knows which pipeline
items it delivers, so the change says so when it is committed, in a trailer in
the last paragraph of its commit message:

```
The pipeline marks what a release shipped from its record

Pipeline: 88
Co-Authored-By: ...
```

`Pipeline: 87, 2` names two items. Name an item only on the change that
completes it; a change that does part of an item, or none, carries no trailer.
The trailer is read as git reads trailers (`git interpret-trailers`): only in
the message's last paragraph, and only when every line of that paragraph is a
`Key: value` trailer; the key may be written in any case. A `Pipeline:` line
elsewhere in the message, such as one quoted as an example, names nothing. A
trailer may sit on a branch commit or on the merge commit that brings the
branch in: the deploy reads every commit it ships, merges included. A
`Pipeline` trailer whose value is not a list of item numbers stops the deploy
before anything is stopped.

### A revert takes an item back

A commit that takes an item back out names it the same way, in a
`Train-Item: Revert 412` trailer (`Revert 398, 399` names two). Every revert
carries one. Within the commits a deploy ships, an item's revert cancels its
earlier `Pipeline` claim: the release does not name it, so the release that
later ships it again is not refused for naming an item already shipped. A
`Pipeline` claim after the revert, in the same range, ships it again. A
`Train-Item` value that does not begin with `Revert` is not read; one that
does, and is not followed by a list of item numbers, stops the deploy like a
malformed `Pipeline` value.

A revert committed before this rule has no trailer. The deploy takes such an
item with `--revert N` (once per item), which it refuses unless a commit in
the range claims N and no trailer has reverted it already. Both kinds are
listed in the record's measurements, so the record says what was taken back:

```json
{"reverts": [{"item": 412, "commit": "...", "by": "trailer"},
              {"item": 398, "commit": null, "by": "flag"}]}
```

`reverts` is left out when nothing was, like `known_reds`.

### A rollback restores a recorded tree

`tools/deploy.py rollback --config CONFIG --release-check SUMMARY FROM TO EVIDENCE`
restores the exact tree of the earlier release `TO` as a new forward commit
whose parent is release `FROM`. `FROM` must be the latest ledger entry.
The live checkout can already be on `TO`, as in a code-only emergency
restore. The releases must use the same database schema.

Use `--prepare` in place of `--release-check` to create and print the
deterministic forward commit. Check that commit in a separate worktree.
An outcome that measures deploys takes checks of that exact commit beside
the currently serving commit. The rollback then uses the normal deploy
checks, backup, runtime verification and fast-forward publication. Use a
separate evidence directory for `--dry-run`.

The verified new release keeps `measurements.rollback` with
`from_release`, `to_release`, and `target_commit`. The ledger preserves
earlier rows and names the new serving commit. The release chart on the
cover marks the new point with the source and target release numbers.
Pass `--chart COVER /abs/PROFILE` with the authorized cover writer's
profile to refresh it from the rollback tool, including when the restored
code predates the marker. In that case a text note beside the chart survives
the older code's refresh. The first paragraph immediately after the chart
is reserved for the **Automatic rollback note** when that marker is present.
A newer writer clears only that generated line and preserves surrounding notes.
The rollback ships no pipeline items. Resolve
any open release before rolling back so it keeps its own release number.
If deployment verifies but recording or publication fails, rerun the same
rollback with its original evidence directory. It finishes from that
verified run and keeps the original verification time. Recovery checks
that the original directory’s server receipt names the current server run
and process, and that the same running process holds an unexpired runner
lease before and after verification. A dry run or a failed backup can
produce an identical commit but cannot resume another attempt. If the
runner is still acquiring its lease, retry once it has acquired it.

## The record

| field | meaning |
| --- | --- |
| `release` | the release number. A deploy's record follows the latest one; the first record an instance keeps names its own number, which the deploy takes from the records the repository keeps |
| `commit` | the full commit the release put live |
| `previous` | the commit that was live before it, or `null` when that is not known |
| `deployed_at` | when the deploy's checks of the new release passed, ISO 8601 with its offset from UTC; for a release recorded afterwards, when its server started at that commit |
| `items` | the pipeline item numbers it shipped, each once, in the order their commits came |
| `measurements` | from the release check's summary, or `null` when no summary was kept (below) |
| `source` | `deploy` when the deploy wrote it, `backfill` when it was recorded afterwards |
| `evidence` | where the deploy wrote its evidence, or `null` |

The view adds `deployed_ms` (the same time in epoch milliseconds),
`recorded_ms` (when the record was written) and `hosted_judgment` (below;
`null` when none is attached).

`measurements` holds the release check's counts:

```json
{"release_check": {"commit": "...", "started_at": "...", "finished_at": "..."},
 "python_units": {"tests": 1106},
 "node_units": {"tests": 740, "pass": 740},
 "native": {"pass": 208, "total": 208, "steps": {"journal": {"pass": 10, "total": 10}, "...": {}}}}
```

When the deploy runs the paired speed check, `measurements.speed_gate`
records the comparison rule and whether a second pair ran. A release with
identical measured application, web and tools trees records that reason
for passing the speed gate. Measurements keeps the samples from both
pairs. The deploy evidence retains both fingerprints and the original
reports.
See [What got worse](targets.md#what-got-worse).

Where the optional SSD seed cache is configured, `measurements.speed_seed`
records how each board was prepared, the comparison that qualified reuse,
the milliseconds saved preparing the Live seed, and the speed step's full
elapsed time. The saved time compares the cost of the original seed with
the cost of copying it into the current run's scratch. The elapsed time
includes candidate seed capture, qualification and any confirmation. The
first pair's duration is recorded separately, so it can be compared with
the first pair on each of the next five landings when they reuse the seed.

Hosted Python jobs are partitions of one `python-units` step, not extra release
checks. The combined summary adds their disjoint test counts once; a missing
partition leaves that required step missing and the deploy refuses it
([unit-shards.md](unit-shards.md)).

A release the deploy took with known reds (docs/tools.md, "Known reds": browser
cases the live release fails too) also lists them; their cases stay counted as
failed in `native`:

```json
{"known_reds": [{"step": "native-colors", "case": "the exact case name", "live_commit": "...",
                 "live_summary": "/abs/live-check/summary.json", "why": "one line"}]}
```

Each known red also says what took it in `taken_by`: `policy` (the policy at
the live commit admits it), `live` (the live release's check failed it) or
`owner_acceptance` (an owner's acceptance file, which `live_summary` names).
`known_reds` is left out when there are none, so a record without it reads as
before, and a reader that does not know it ignores it, as it does `skipped`.
When this release's check runs steps that the live commit's policy
(`.github/check-baseline.json`) does not review, `steps_beyond_policy` lists
them by name (`["native-card-marks", "native-webkit-invite"]`), so the next
policy covers them, whatever the deploy took: a summary that passed, known
reds, or a merged train. It is left out when there are none, or the live
commit keeps no policy, like `known_reds`. When the policy cannot be read, or
names no list of required steps, `steps_beyond_policy_unread` says why
instead: not read is not "none beyond it", and the deploy goes on.
A release the deploy took on the run of another commit whose tree is its own
(docs/tools.md, "A merged head its pull request's run judged": a pull
request's run judges GitHub's merge of it, not the merged head) keeps both
commits and the tree, and says its own commit's hosted judgment is pending
until the push run on it is attached (below); `release_check.commit` is the
judged commit, whose run the counts come from:

```json
{"judged_tree": {"judged_commit": "...", "commit": "...", "tree": "...", "judgment": "pending"}}
```

`judged_tree` is left out for a release check of exactly the release's commit.
It sits inside `measurements`, which the store keeps as one JSON object of at
most 16384 bytes, so the record's own fields and the admin verb are unchanged;
a record too large for that is refused before anything stops.

A release deployed on a scoped run (docs/tools.md, "A small fix", item 608) ran
the units, the deploy's refusals, the wake replay and only the browser steps its
files touch. Its counts are of those steps, and `scoped` says which ran and which
did not, and that its full run, which follows on the deployed head, is pending:

```json
{"scoped": {"live": "...", "changed": ["web/aim.css", "docs/health.md"], "steps": ["native-health"],
            "not_run": ["native-journal", "..."], "full_judgment": "pending"}}
```

`scoped` is left out of every other record, like `skipped`. When the full run
lands it is attached beside the record, as an ordinary train's hosted judgment
is (below): the record keeps saying `"pending"`, and the view's
`hosted_judgment` is the run that landed.

A release deployed from a merged train (docs/tools.md, "A merged train") ran no
local release check, so its measurements hold none of those counts, only the
train as the deploy read it (and `steps_beyond_policy` when there are any):

```json
{"train": {"file": "/abs/train.json", "pr": 31, "kind": "ordinary", "merge_commit": "...", "merged_tree": "...",
           "release_branch": "release/live73", "items": [{"item": 481, "approved_head": "...", "review": "m-..."}],
           "hosted_run": null, "judgment": "pending"}}
```

An ordinary train's `judgment` is `"pending"`: GitHub judges it after the
merge (or, when the train came with a judgment of its merge commit, that
judgment, in the form below, its `head` the merge commit). A judged-first train's is the judgment it came with: `head` (the parent
of the merge commit its runs name), `producer_runs` and `verdict_checks` (each
`{kind, id, name, head_sha, status, conclusion}`, as GitHub listed it) and
`audit`. `hosted_run`, when given, is the run on the merge commit as GitHub
listed it at the deploy. The Health page's latest release says such a record
ran no release check here and says its judgment, never that checks passed
([health.md](health.md)).

When an ordinary train's hosted judgment lands, or the push run on a release
deployed on another commit's run with its tree (`judged_tree`, above), or a
scoped release's full run, it is attached to the record: a separate fact,
written once, shown by the view as `hosted_judgment` in the judged-first form
above, its `head` the release's commit. The record itself keeps saying
`"pending"`, as it was written; a reader takes `hosted_judgment` for what
landed since. Only a record whose train is ordinary and pending, whose
`judged_tree` judgment is pending, or whose `scoped` says `full_judgment`
`"pending"`, takes one (`JUDGMENT_NOT_PENDING` otherwise), every run and check must name the
release's commit (`JUDGMENT_OF_ANOTHER_COMMIT`), the same judgment again
returns the one attached (`"attached": false`), and another is refused with
`RELEASE_JUDGED`. The store refuses to update or delete a judgment.

A record never changes: the store refuses to update or delete one. Writing the
same record again returns the one already there (`"recorded": false`), so a
retried deploy step or a backfill run twice adds nothing. A different record
for a commit or a number already recorded is refused with `RELEASE_EXISTS`. An
item ships in one release: a record naming an item an earlier record names is
refused with `ITEM_SHIPPED`. A
record without a number on an instance with none is refused with
`RELEASE_NUMBER_REQUIRED`.

## Writing and reading

- `bin/aim-next-admin record-release --profile /abs/profile.json --record /abs/release.json`
  writes one record from a JSON file holding the fields above (`release`,
  `previous`, `measurements` and `evidence` may be left out). It is an
  operator act on the local instance, never an HTTP route; it prints the
  stored record and whether it was written now. If opening the store or
  writing the record returns a retryable `DATABASE_BUSY`, the command waits
  up to 250 ms between attempts. Each attempt checks the original actor and
  binding and submits the same saved record. No new attempt starts after
  60 seconds of elapsed time. An in-progress transaction may finish later.
  Exhaustion returns the busy error and exit 75. Other errors stop immediately.
  An identical record already committed counts as success (`recorded: false`).
  Each invocation reports three top-level fields in its success or error JSON.
  `record_attempts` counts attempts to open the store and write the record.
  `busy_results` counts retryable `DATABASE_BUSY` results, including the last
  one on exhaustion. `retry_waits_ms` lists the requested sleeps rounded to
  the nearest millisecond, including a shortened final wait that uses up the
  budget. A clean write reports `1`, `0` and `[]` respectively. Deploy saves
  this output in each write's `stdout` in `11-release.json`.

  Writing the record of the next
  release also ships the outcome's release, in the same transaction; a record
  of an older release takes only the items it names out of it. The record is a
  fact of every outcome's pipeline, and what each piece holding them has become,
  and its topic, is the state derived from those facts
  ([pipeline.md](pipeline.md#the-release)).
- `bin/aim-next-admin record-release-disk --profile /abs/profile.json --record /abs/disk-freed.json`
  attaches the landing cleanup's `disk-freed` measurement beside a verified
  deployment. The receipt names `workspace_id`, `release`, `commit`,
  `before_bytes`, and `after_bytes`. The command validates these fields before
  opening the store. It retries only a retryable `DATABASE_BUSY` while
  opening the store or writing the reading. Every attempt rechecks the
  original actor and binding and uses the same reading. The command waits
  at most 250 ms between attempts and starts no new attempt after 60 seconds
  of elapsed time. Exhaustion returns the busy error and exit 75. Other
  errors stop immediately. An identical retry returns the first reading
  with `recorded: false` without repeating cleanup.
- `bin/aim-next-admin attach-judgment --profile /abs/profile.json --release N --judgment /abs/judgment.json`
  attaches a release's hosted judgment, or a scoped release's full run (above), from a JSON file. Like
  `record-release` it is an operator act on the local instance, never an HTTP
  route. `tools/releases.py attach-judgment` reads the judgment from GitHub and
  calls it (docs/tools.md).
- The `releases` view takes `cursor`, `limit`, and `order`. The default
  `order: "number"` sorts by descending release number. The chart snapshot uses
  `order: "deployment"` to sort by descending deployment time, with descending
  release number for ties. In either order, `next_cursor` is the last release
  number on the page. With deployment order, `before_deployed_ms` is an
  exclusive UTC millisecond bound. Pass the same order and bound when
  continuing a page sequence.
  Every enabled member of the instance can read the view over `/api/view`.
- `bin/aim-next --profile P releases [--limit N]` prints one line per release,
  newest first; with `--json` it prints each page the view returned.

`tools/deploy.py` writes the record (docs/tools.md); `tools/pipeline/build_pipeline.py`
reads it to build the pipeline page.

After recording a verified new release, the deploy fast-forwards the configured
`release_branch` on the live checkout's `origin` remote to the recorded commit
and reads the branch back from the remote. Its `12-release-branch.json` evidence
keeps the branch, old head, shipped head and read-back; only an equal read-back
is success. An ancestry check and an explicit lease on the fetched old head
permit only a fast-forward from that unchanged head. A missing branch is never
created, even if deleted between fetch and push; any intervening move refuses.
Divergence, a failed push or an unreadable or unequal read-back exits non-zero,
leaving the live release and its record as written. With no configured branch, the evidence says it was not moved;
a dry run, refused deploy or restart never moves it. This evidence is separate
from the immutable release record, which already states what went live.

## Releases recorded afterwards

A release can go live without its record: releases 18 and 19 shipped before
deploys wrote records, and a deploy can stop after the restart. The system
records them from what it keeps:

- The repository keeps the records of releases 18 and 19 in
  `tools/pipeline/releases/`. A deploy writes those its instance lacks first,
  once they are its records: it records one of them, or, while it records
  none, the newest is the live commit or one of its ancestors. So the next
  release's number follows 19 without being typed, even when only one of the
  two was written by hand.
- A deploy whose live commit is not the latest record's commit records each
  commit a server was started at since that record, in the order they started:
  each is a release, numbered on from the latest, with the items named since
  the commit before it and the time a server first started it. Two deploys in
  a row that put their release live without its record are two releases.
- A deploy of the live commit is a restart and writes no record of its own.
  So running a deploy again at a commit that went live without its record
  records that release once, from its server's run record, with no
  measurements.
- The record of a release that went live without one is the next release's
  record, so it ships the release being put together, whatever commit that
  release was checked at ([pipeline.md](pipeline.md#the-release)). After a
  deploy that stopped past its restart, that release is the one it put live,
  still in deploy, and its record ships it as it should. When a commit went live
  outside the release (finished by hand) while another release was being put
  together, the release the next deploy moves into deploy is shipped under the
  older number by the record written before the deploy's own; its items go back
  to building, and the deploy's own record lists them under its number. The
  deploy does not refuse when the release it moves is numbered other than the
  record it writes: in the first case that difference is the recovery above, and
  in the second, recording the live commit's release by any route (a restart, or
  by hand) ships the open release the same way, so a refusal would leave nothing
  else to do. Only a rule that ships a release by the record of its own commit
  would avoid it, and that is a change to how a release ships, not to the deploy.

The same records can also be written by hand on an instance at schema 23 or later,
without a deploy, once per file:

```sh
LIVE=/path/to/live/checkout INSTANCE=/path/to/instance
"$LIVE/bin/aim-next-admin" record-release --profile "$INSTANCE/tony.profile.json" --record "$LIVE/tools/pipeline/releases/release-18.json"
"$LIVE/bin/aim-next-admin" record-release --profile "$INSTANCE/tony.profile.json" --record "$LIVE/tools/pipeline/releases/release-19.json"
```

Running them again changes nothing, and neither does a deploy after them.
Release 19's measurements come from its release check's summary. Release 18
ran before that tool kept a summary, so its measurements are `null`: the only
count for it is a sentence written by hand on the pipeline page, and a record
holds what a check measured, not what someone wrote down.

For a reviewed base move, `measurements.train.base_move` v4 records the evidence validated by `tools/base_move.py`. Its original `judgment`, raw failed-step flags/counts, controller refusal and source summary reference remain unchanged; a durable source audit binds every original red. The separate record names the new live base, assembly, resolution review and own-case artifacts, without claiming another full run.

### Compact storage for deploy records

Every new deploy record, train or local summary, uses this storage form after
the existing full guard passes. Historical records/backfills keep their original
form. This is not judge input: `tools/train.py` still reads the full train and
validates every source/controller/review/receipt fact before planning a record.
Core's 16384-byte measurement limit and its record/admin contracts do not change.

Before stopping anything, the deploy saves the **entire** measurements object
(including reverts and policy qualifications) as canonical UTF-8 JSON: sorted
keys, compact separators, literal Unicode, no NaN and no trailing newline.
The fixed filename is `release-N-measurements.json` inside that deploy's owned,
absolute, resolved evidence directory. Paths are at most 1024 UTF-8 bytes; full
payloads are at most 16 MiB. Publication is atomic, durable and never overwrites
an existing file. An existing unequal file, symlink, foreign owner, unreadable
file, partial write, bad hash or read-back mismatch refuses before stopping.

The row's `measurements.full_measurements` is
`{version: 1, path, sha256, bytes}`. It binds the canonical complete measurements,
not a rewritten subset. `train.judge_receipts_sha256` still binds the complete
producer-run and verdict-check lists; receipt obligations retain their count
and digest and now also name their location in the full file.

The storage projection uses a fixed **512 canonical UTF-8 byte share per
section** (one thirty-second of Core's unchanged bound), for every release
and every section name. A large section with no
inline result/qualification facts becomes `{count, sha256, path, pointer}`:
count is its number of entries (characters for a string), SHA-256 covers that
whole canonical section, path is the fixed basename of the full immutable
measurements file and pointer is its RFC 6901 JSON pointer in that file.
The sole absolute `full_measurements.path` anchors every section in the same
evidence directory; section paths are never opened independently. This avoids
repeating an up-to-1024-byte directory for every reference. No separate
mutable section file or invented receipt is introduced.

Inline facts are a positive preservation contract, not a list of sections to
shrink: existing count/decision reader inputs (`release_check`, `python_units`,
`node_units`, `native`, `known_reds`, `skipped`, `scoped`, `judged_tree`, `reverts`,
policy qualifications, train `items`, `judgment`, `hosted_run`) and explicit
`review`, `audit`, `controller`, `output`, `refusals`, `conclusion`, `status`,
`passed` and `exit` values remain exact. A container with such facts, counts,
or run/attempt identities keeps its shape and scalar identities; its other
large children are projected recursively. Large lists of result records keep
every record in order. Large inventories inside counts may become references;
the numeric counts and step identities stay inline, including long scalar
name/id/step/case/phase/engine/head/head_sha values in result containers.
The counts context follows every nested mapping and list, rather than ending
at the first mapping. Those mappings and lists retain each scalar at its
original location, including numeric arrays, booleans and nulls. Only a bulky
string-list inventory inside that context may become a section reference;
containers of records or numeric counts are walked. Unknown unsupported shapes
or facts that exceed the final row bound refuse before publication.
A still-large dictionary whose children were projected also carries
`_storage_projection`, binding its whole original
section. That key is reserved throughout complete input. The root is already
bound by `full_measurements`.

This leaves original source failure conclusions, failed-step identities and
raw numeric counts, red count, controller refusal and accepted own results
inline. Individual failure names and bulky artifact inventories remain exact
in the full file, with section references rather than being relabeled or
omitted from evidence. No digest means green. Protected writing is never
truncated; if protected facts plus references cannot fit Core's unchanged
16384-byte bound, preparation refuses before publication/stop. This projection
is storage only and is never accepted as full guard input.

The pipeline board (`Pipeline._shipped_numbers`, `pipeline_state` and the legacy
page builder) reads release number, items and deploy time. The CLI release/count
reader additionally reads local counts; other decision readers read
skipped/scoped and train kind/judgment.
Health's `_release_check`, `_release_train`, `_release_scoped`, Core's
`judgment_pending` and `check_reading.steps_of_measurements` retain exactly their
existing answers. The scorecard's release read uses number, deploy time, items,
head and previous. All these fields, item approved heads/review qualifications,
all original judgment entries (including failure conclusions), source red counts,
controller refusal and raw Pool results remain inline and exact; bulky inventories
are bound to their whole canonical sections in the full file. A digest never
means green.

Planning validates the compact row with Core before any stop. Full read-back
and exact reprojection are required again immediately before record commands;
release filename, train merge head, shipped items and qualification/receipt
differences refuse. New release JSON is also published once without overwrite.
The deploy captures `deployed_at` immediately after successful real verification,
before evidence/record writing, retaining it in `10-verify.json`; it is never
the later record time. A record
failure cannot advance publication or claim recorded completion. A failure
before stopping leaves the prior runtime alone; a failure after verification
reports the already-live but unrecorded release honestly for coordinator
recovery. This correction adds no deployment/recovery bypass or new CLI verb.

## Release chart predictions

The `cover --release-chart` command writes version 6 of the
`theseus-chart` fence and sets the cover's first line from that snapshot.
It keeps the newest 12 releases and their quotable passages. It reads ten
earlier releases for the rolling median. Saved fences in versions 1 to 5
still draw with their original history and forecast.

New version 6 fences set `lead_split: true`. Each shipped item carries
`building_ms` and `filed_to_build_ms`, with null for unavailable evidence.
Building sums completed Build rounds on the item's source piece. A round ends
at its first in-round freeze or its recorded leave time. A split is known only
when at least one round has a freeze. Waiting to land is the rest of the
elapsed time through deployment. The longest item's elapsed time and split
set the release bar. The release passage lists each item's own split and any
time from filing until Build. Older saved fences keep their original display.

Use `cover MESSAGE --release-chart OUTCOME --release-chart-since YYYY-MM-DD`
to show the releases on one local calendar date. The version 6 snapshot
saves the date, the writer's named time zone and both midnight bounds in
`range`. The upper bound excludes the next day even across a daylight
saving transition. A refresh without a date keeps a saved range. Ten
earlier releases seed the first rolling median. The cover budget still
trims the oldest plotted releases and their passages together. The chart
labels the saved date and counts the plotted releases.
The live finish card is shown when the snapshot time falls in the saved range.
For the first six hours of that day its pace and timeline start at midnight.
When an older deployment references an item absent from the pipeline, its
release remains in the chart with the item number and an unavailable title.

The `day` object contains the snapshot time (`at_ms`), the unshipped
Next count, the shipped item count and the pace per hour over the preceding
six hours. Its `recent_releases` triples carry the release number,
deployment time and item numbers for the timeline over those six hours.
The expected finish is now plus the Next count divided by the pace.
`expected_ms` is null until the six-hour window includes a shipped item.
`slow_ms` is now plus the Next count times the latest rolling median and
is present as a time only when it is later than the expected finish.

`up_next` follows the first four queue positions. Its rows carry the item
number, title, external wait, hold reason, saved first time and elapsed
late minutes. An open person wait, a hands-on item or a recorded hosted
evidence wait takes the place of a new time. An item that gets a time keeps
it in `day_predictions` until it ships. Each pending timestamp lists
its item numbers and inclusive ranges. Late minutes measure time past
that first time at refresh, even if the item has since acquired a wait.
The writer clears shipments found while reading the history and asks the
Next read to check the remaining item numbers against recorded shipments.
A new queue time adds a Build-to-Live allowance to the expected start
from the day pace. At first Build, Core saves the builder’s live estimate
supplied with that entry, or the measured median elapsed time from Build to
Live for the item’s effective size. Both calculations use up to 64 comparable
Builds from the 40 newest release records available at the time. Items that
shared one Build and deployment count once. With no sample for that size,
Core uses the recent overall median or a 45-minute allowance when there are
no measured Builds. Later estimates and returns to Build keep that first time.
The chart writer obtains the allowance and any recorded Build-entry time in
its existing Next reads. The Build-entry time supersedes a saved queue time.

New v6 fences store `build_allowance: true`. The first refresh replaces
older pending times that were based on pace alone. Saved revisions retain
their source text. The past charts show elapsed and lead times, and the chart
opens from its saved fence. On a verified release card, the **Build-entry
forecast** grade uses the latest first forecast across all shipped items
when every item has one. The **Current live forecast** grade compares the
latest recorded deadline with the same actual Live time. Both grades use
whole minutes. A pre-change item can use a forecast supplied at its first Build.
When the finish moves earlier, a kept time can still follow it.

The writer saves its named time zone as `day.time_zone`, using UTC when a
named zone is unavailable. The cover line and the finish card use that
same zone. Saved revisions without a display zone retain their original
cover line and both past charts.

On refresh, the chart reads the deploy's `06-migrate.json` in the release's
recorded evidence directory when its `02-release.json` names the same release
and commit. A completed migration with a later schema version writes
`schema_step: true` on the release row. A recorded skip or a successful
migration with equal versions writes `schema_step: false`. Missing, incomplete
or mismatched evidence leaves the optional field absent.

The gap chart uses horizontal stripes for **Schema step** and a solid bar for
**No schema step**. In a chart with recorded classifications, other releases
use a neutral outline. Older snapshots render without the new legend. The
browser reads the marks from the snapshot, and the release passages include
the words for classified rows.

For items in Now and Next, the release pipeline's item read includes a
`forecast` with its estimated `path` and `waiting_on`. The reading uses
Core's stage, current landing-path record and the release slot. It makes
no Git or GitHub calls. A missing, stale or uncertain reading uses
`landing_path` (landing path not checked yet) and estimates the judged
path. The other waits are `build`, `auditor`, `local_comparison`,
`hosted_evidence`, `holding_ask`, `landing_offer` and `landing_slot`.
An ordinary item needs its current sent offer before it can take a slot.
An already combined ordinary release reports a later Audit or Ask hold.
A judged release in Combine or Checks reports its hosted evidence wait.
The version 4 chart keeps its existing fields.

Saved version 5 forecasts use separate ordinary and judged medians for
the approved Review visit and the interval from approval to live. It
reads recent release records and their source pieces. Build keeps its
size estimate until Review, and a landing waits for both its remaining
work and its turn in the existing pipeline order. Each forecast row
stores its wait next to the projected gap. Version 5 measures the first
gap from the forecast time or the latest deployment time, whichever is
later. When that anchor moves, the current ETA moves and the first
estimate stays saved. Version 5 carries over first estimates from
version 4. A refresh with the same forecast stays on the same cover
revision.

The day chart names the recipients of a pending pipeline Ask. A held item in
Now appears above Up next without changing the Next count or forecast pace.
Its saved Build-entry deadline comes from the same bounded pipeline read
as the recipient. Once the deadline passes, Waiting now shows the whole
minutes past it alongside the Ask link.
The cover keeps the Ask reference alongside that chart revision. Only the
named recipient with current read access gets a link to the Ask. The forecast
uses the same open Ask records as Waiting on you, so a topic already counted
there gains no extra count from appearing on the chart.

The day chart's finish estimate covers the Next items whose prerequisites
have shipped. The cover counts the other items separately and groups them by
their outstanding prerequisite numbers under Waiting on other work. They
receive no time until a later refresh sees that their prerequisites shipped.
Each generated finish forecast keeps its covered item numbers and promised
times in that cover revision. On the registered day cover, Core keeps an
item's first published promise for grading. Publishing a fresh chart checks
both its cover revision and the pipeline snapshot it read. A queue change
between reading and writing asks the writer to refresh the chart. An item that reaches Build with
no published promise uses its recorded Build-entry estimate or size allowance.
Deployment grades each item against that saved time. The release chart and
Measurements read the same per-release `prediction-miss` records. Positive
minutes are late and negative minutes are early. Past releases without a
recorded promise do not acquire a grade retrospectively.
The `check_readings` view accepts `check_id: "prediction-miss"` for a
machine reading. Its `prediction-miss` section pages by release number with
its own `next_cursor` and gives each item's promised time and signed
`miss_minutes` alongside the actual deployment time.

New chart covers keep one plain release passage per history row after the
`Release passages` line in the same fence. The chart and its passages come
from the same snapshot and are trimmed together to fit the cover. Both plots
use the same stored passage. Hover a release and press Return, select part of
its readout, or tap the release and choose Quote. The reply keeps the saved
cover revision and the exact selected source words. Localized times appear
below the passage. Earlier chart fences without saved passages still display.

Saved projected rows have passages in the `Projected passages` section.
Their wait is the same in both charts and in a quote. The browser places
its local forecast time in the readout, between the item and the wait.

When the landing kit's `release_chart_cover` names an existing release chart,
it refreshes that cover after a release and after it records a landing path,
comparison, or offer. A refresh uses the selected landing seat's CLI and
pipeline. The kit queues the changed receipts, updates the cover in one
process at a time, and skips settled receipts. It recovers a lost chart
answer from the saved request. The kit uses `--release-chart-on-change`
so a new reading that leaves the forecast unchanged keeps the current
ETA and cover revision. Aging a release out of the six-hour window or
increasing an item's late minutes can change that reading. Calling
`cover --release-chart` directly advances the snapshot time without
changing a saved first prediction. An unreadable
or refused refresh reports the reason in the landing output.

## Keep the current day cover

The person who opens the daily dossier registers its first message with
`aim-next day-cover OUTCOME MESSAGE`, where OUTCOME is the release pipeline.
`aim-next day-cover OUTCOME` shows the current binding and its revision.
Use `--expected N` to fence a change on an earlier read or `--clear` to stop
automatic updates. The dossier must be on the record in an open topic. Its
outcome and the release pipeline must have the same owner. An owner or
coordinator of the dossier’s outcome who can read the pipeline can register
it. An outcome’s owner or pipeline coordinator can clear its binding.
Changing to a new day uses the same command with the new dossier. Core
retains the selection through a runner restart or a fresh installation
against the same instance.

After recording a deployment, the landing kit asks Core to update the
registered cover’s release status and existing Now and Next strips. If no
strip exists, Core adds one to How. Now lists the unshipped active items
in Core’s pipeline order. Next names the first startable item. The
registered cover receives the release chart even when the kit has a
separate `release_chart_cover`. If both settings name the same cover,
the configured chart refresh supplies its chart. The forecast stays
first, with the release status following it. An authored Next note
stays with the cover prose. A replay of the same deployment leaves
the cover as it is.
The landing caller receives the result of the refresh without needing
access to the dossier. A chart with an explicit calendar range keeps that
range. Registration takes effect on the next deployment or Health refresh.

While Health reports a gap of more than 40 minutes, the runner updates only
the release status. It names the first active item and its stage, the first
item waiting to start in Now, or the first startable item in Next. Core keeps the update
time, at most once every 20 minutes for the same release. An agent or person
who edited the cover in the preceding 15 minutes keeps their words. The
status and forecasts use existing cover revisions. Other cover fields
remain available for the reader’s work.

The runner also keeps a short Health warning line on the registered cover.
It uses the Health disk floor. When a read is refused in the past minute,
the cover says the database was busy and some pages may not have loaded.
Health shows the refusal count.
Each warning clears when its reading clears. A recent cover edit delays
release-gap wording. The cover gets a new status when the running code names
a different recorded release, including after a code-only rollback. If a
later deployment keeps its runner, the status uses the latest recorded release.

The runner prepares each day-cover history batch using a read snapshot.
It deletes the selected rows only when the snapshot's commit sequence still
matches. If a write intervenes or the reference snapshot cannot be verified,
cleanup skips the batch and the runner can renew normally.

Core exposes `pipeline_day_cover` with `workspace_id`, returning the selection
revision and the dossier's first message when the caller can read it.
`pipeline.day_cover_set` targets `workspace_id`, takes a nullable
`message_id`, and requires `day_cover_revision`. The landing kit uses
`pipeline.day_cover_refresh` with `workspace_id` and the just-recorded
`release` and `commit`, fenced by `day_cover_revision`. With `chart: true`,
Core prepares a chart using the registrant’s access and only commits it if
the registration, release, cover, and pipeline observations still match.
The owner and pipeline coordinator also read the deployment still due for a refresh.
Core rechecks the registrant's access and accepts the refresh from the
pipeline owner or coordinator.

After verifying the built-in refresh and runner on the bound dossier,
retire `day-root.txt` and the local `gap-alarm3.sh`, `takt-cover.py`,
`refresh-cover.sh`, and `chart-eta.py` jobs that maintained these fields.
