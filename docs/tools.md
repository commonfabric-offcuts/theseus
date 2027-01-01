# Tools

The tools under `tools/` check a commit, prove a check catches what it claims to, and deploy a checked commit. The Python tools use CPython 3.9 (`/usr/bin/python3`) and the standard library. Their checks are in `tests/test_tools_*.py`. Instance, profile, and browser paths come from arguments or configuration.

## New Mac toolchain

Start with the [Mac install checklist](macos-install.md) and run
`tools/check_mac_install.sh`. The checker uses macOS Bash so it can report a
missing Xcode Python alongside the other tool results.

## SQLite in the landing kit

Keep the kit and its rehearsal target in separate private source parents.
An absent `.theseus-sqlite` directory selects the system binding. A managed
checkout verifies the native extension in its physical parent before Core
imports SQLite. Load Core first in every fresh process, including media
staging, migration and READ. Both the scale and real-data launchers refuse
mixed parents. The readiness rehearsal copies the checked extension beside
its disposable clone. A predecessor that predates the selector still uses
its system binding until fast-forward.

Keep the split kit on system SQLite until the runtime consumer changes
for the speed fixture, speed archives, wake replay and other tools have
also landed and passed their managed checks. Before a separately approved
activation, provision and verify the same reviewed extension in every
physical source parent, including the landing kit, deploy guard, Live,
runner-sources and the carry worktrees directory (`worktrees` in the
landing settings). Check the actual parent of each resolved SPEC worktree.
Landing preflight checks that worktree and the guard against the kit in
an isolated process before backup. The rehearsal launchers check the
worktree again when they run. Neither step provisions a shared parent.

Qualify each version on disposable copies before using it for a landing.
Record the kit and target commits, the loaded module and SQLite source ID,
the current-schema read, and an upgrade with rollback, media, integrity and
stop-to-ready timing. Run the production-scale round trip separately.
Keep Live and the installed kit unchanged during qualification. The selector
alone does not activate a native extension or change the journal mode.

## Guarded SQLite runtime

The Mac serving installation uses one reviewed CPython extension. It contains
SQLite [3.55.0](https://www.sqlite.org/releaselog/3_55_0.html), which includes
the [WAL reset fix](https://www.sqlite.org/wal.html#the_wal_reset_bug). This
installation does not select WAL. Existing databases stay in DELETE mode.
The system Python and the CLI, including commands already issued to seats,
keep their original paths. No system or site package is replaced.

Download the [CPython 3.9.6 source](https://www.python.org/ftp/python/3.9.6/Python-3.9.6.tar.xz)
and [SQLite amalgamation](https://www.sqlite.org/2026/sqlite-amalgamation-3550000.zip)
under their original filenames to a private directory. Run the following in
the reviewed checkout on the build Mac. The tool checks both archives, the
published SHA3-256 of sqlite3.c and the final native bytes. A different SDK
or compiler may produce a different digest. Stop for review if that happens.

```sh
/usr/bin/python3 -IB tools/sqlite_build.py build "$SOURCES" "$OUTPUT"
/usr/bin/python3 -IB tools/sqlite_build.py install "$OUTPUT" "$PARENT"
/usr/bin/python3 -IB tools/sqlite_build.py verify "$ROOT"
```

`OUTPUT` must be new. Build once, then install the same output into each
distinct, private parent of a source checkout. These include the parent of
Live, the instance's `runner-sources` directory, the parent of the verified
deploy-tool checkout, and the parents of the landing kit and the worktrees
it rehearses. `ROOT` is an individual checkout or prepared runner snapshot.
Use the physical source root after resolving symlinks. Only its immediate
parent selects the binding. Verify each root with both
`/usr/bin/python3 -IB` and the configured service Python. Save the resulting
binary path, SHA-256 and `sqlite_source_id()` with the build receipt. Require
the same digest and source ID for every root. Each isolated CLI and recovery
child selects it afresh. Tools that import Core must do so before importing
`sqlite3`. Verification imports the CLI, server, admin and runner modules
in a fresh process and checks JSON, FTS5, RTree and column metadata.
A prepared runner snapshot omits the web build tools, so its probe imports
the runner, CLI and admin only.
Deploy probes both launch interpreters before stopping the old processes.
Paired speed comparisons copy the same checked binary beside both extracted
trees. The seed key distinguishes managed and system SQLite.

The installer publishes a private `.theseus-sqlite` directory atomically
and refuses to replace one. A missing directory means an unmanaged checkout
using the standard library. Once the directory exists, the launcher
refuses missing or altered bytes, symlinks and paths writable by others.
A different ABI or a preloaded SQLite binding also stops startup. Never place
a managed installation beside unrelated development checkouts. After an
SDK or SQLite upgrade, build and review
the new pin and repeat the isolated rehearsal before replacing anything.

### Stopped installation and rollback

1. On an isolated restore, verify both the bounded online and stopped backup
   paths, manifest and media hashes, standalone `mode=ro` in a sealed directory,
   `integrity_check`, foreign keys, an exact operation and a new write.
   Repeat with the actual candidate and the prior release. A WAL source also
   needs the separately qualified backup normalization before activation.
2. Stage the reviewed guard and include `aim_next/__init__.py`,
   `aim_next/sqlite_runtime.py` and `tools/sqlite_build.py` in its verified
   file manifest. Never edit an installed guard. First release the loader
   with the system binding while still in DELETE mode. Stop the processes,
   install the reviewed extension and verify each root before restarting.
   Before a managed deploy,
   verify every root as above. Keep the previous checkout and bundle.
   A runtime installation or removal requires a full stop and restart.
   Never switch an extension underneath a running process.
3. For a journal change, require the installed guard's release-specific
   `runner_policy` to report `restart` with the protected journal or store
   code changed. A `keep` plan skips migration. Stop there if it appears.
   Confirm the supervisor, runner and server stopped and no authority holder
   remains before the WAL-capable admin migrates. Verify the reported mode
   and preserved schema before starting services. Never issue a raw PRAGMA
   against a serving database.
4. If a later WAL activation must roll back, stop those processes again.
   **Use the WAL-capable checkout and verified binding first**, with the
   exact database, instance and bound profile from that installation.

   ```sh
   "$PYTHON" -IB "$WAL_ROOT/bin/aim-next-admin" migrate \
     --db "$DB" --instance "$INSTANCE" --binding "$PROFILE" --journal-mode delete
   ```

   Require success and a readback of `delete`. A busy guard or unconfirmed
   mode means stay stopped and retain the WAL-capable source and sidecars.
   Never delete a journal or sidecar by hand. Only after confirming DELETE
   may the operator restore the former DELETE checkout. To undo the native
   installation, move each installed directory intact to a new private
   holding path while stopped. Recheck the former CLI, runner and server,
   the exact operation, database integrity and media before reopening.

### Clean stop before ownership handoff

Before capturing the source inventory, stop new work and close all readers,
including CLI and backup processes. Complete a clean shutdown with the
verified WAL-capable installation so a read-write connection closes last.
A read-only connection closing last can leave `-wal` and `-shm` behind.

Capture and verification refuse with `HANDOFF_CHANGED` if a `-wal`, `-shm`
or `-journal` path exists, even when empty. Never remove these files by
hand. If they remain before capture, keep the original binding, repeat the
clean stop on the authorized source and check again. If they persist or
appear after capture, halt the handoff and preserve the files and snapshot
for review. Do not open the target for writes to clear them.

## Mutant helper: `tools/mutant.py`

A check is load-bearing only if it fails when the behaviour it covers is broken. The helper breaks it, runs the check, and puts it back:

```sh
tools/mutant.py --name drop-guard \
  --replace aim_next/marks.py 'if not pending:' 'if False:' \
  -- /usr/bin/python3 -m unittest tests.test_marks
```

- Each `OLD` must occur exactly once in its file, or nothing changes (exit 2). `--replace` can repeat; replacements in one file apply in order.
- The command runs with the mutant in place and its own `PYTHONPYCACHEPREFIX`. It kills the mutant only by exiting non-zero and printing a line matching `--killed-by`. The default is a failed assertion: unittest's `FAIL: test_name` line, or `ERR_ASSERTION` from `node:assert`, which both node reporters print. A crash, an exit without such a line, or a test module that cannot load is not a kill: a mutant that breaks the syntax makes `unittest discover` print `FAILED (errors=1)` and `node --test` print `not ok`, with no assertion run.
- The files are written back byte for byte, even when the run is interrupted, and the command runs again as a control with a fresh `PYTHONPYCACHEPREFIX`. It must pass.
- Exit 0: killed, restored, control passed. Exit 1: the mutant survived or the control failed. `verdict.json`, `mutant.log` and `control.log` are in `--evidence` (default: a new temporary directory), with a copy of each original file.
- Every mutated file must be in one git checkout (or, outside git, one folder); otherwise nothing changes (exit 2).

Run it in a worktree that nobody else is editing, since restoring writes the files back as they were when it started.

### What a reviewer gets

A reviewer can check each kill against the exact revision it ran on, without trusting the author's description. That needs a commit: make the evidence a reviewer will verify on a clean checkout of the commit under review.

- `verdict.json` records `revision`: the checkout's root, `git_dir` (the repository's own directory, a worktree's common one, which stays when the worktree is removed), its `commit` and `dirty`, git's porcelain listing of uncommitted and untracked changes when the mutant ran (all three `null` outside git). `replacements` lists each `OLD` and `NEW` in order, by path in that checkout, and `hashes` gives each file's sha256 as it was, as mutated, and as restored.
- `mutant.patch` is the change as a unified diff.
- `checkout/` is the tree the mutant ran in, kept until review: the recorded commit (by `git archive`), with the uncommitted changes and untracked files copied over, deleted files removed and the mutant applied. Ignored files are not in it. Running the same command there shows the kill again.
- `tools/mutant.py --verify EVIDENCE` checks the kill against the recorded commit, which it reads from `git_dir`, so it works after the worktree is gone. It requires that the verdict shows a kill (killed, restored, control passed, and its failed line is in `mutant.log`), with a hash for every mutated file; that the tree was clean; that each copy of an original hashes as recorded and is the file at the commit; that each recorded replacement occurs once and turns it into the recorded mutant; and that the kept checkout is exactly the commit (as `git archive` gives it) with only the mutant applied. Exit 0 when all hold. Exit 1 names each one that does not, including a run on uncommitted changes or outside git (no commit holds what ran) and a repository that can no longer be read.
- `tools/mutant.py --reviewed EVIDENCE` removes `checkout/` once the review is done and records `checkout_removed_at` in the verdict. The verdict, patch, logs and original copies stay.

A run that reuses an evidence directory replaces its verdict and its checkout.

## Act ledger: `tools/acts.py`

A release's acts, and the check that holds each one, are listed in
`tests/acts.json`. Each row names the pipeline item, the act in a person's
words, a break (one or more `[file, OLD, NEW]` replacements that stop the act
where the code does it) and its check: `{"node": "tests/x.test.mjs"}`,
`{"python": "test_x.py"}`, or a browser mode and case filter,
`{"native": "reading", "case": "reading 👍 in the Reader"}`.

A case filter goes to the harness unchanged and is read as that harness reads
it. The persistence harness (every mode from `journal` to `reading`, `live`
among them), the WebKit harness (the `webkit-*` modes) and `openings` read it
as a regular expression, so what one reads as syntax in a case's name (a
bracket, `?`, `+`, `.`) is escaped with `\`: `"... once it is back
\\(reader\\)"` in the JSON. `compose`, `fence-copy` and `card-marks` read it as
text, each part split at `|` selecting the names that hold it. A filter that
selects no case runs none and prints no `FAILED` line, so its act could never
be caught; `tests/test_tools_acts.py` fails on a filter read as a regular
expression that does not select the name its own words spell out, and on a
`\` in a text filter. An act's words say what its check does when the case
runs alone, as `tools/acts.py` runs it, not what it does only after the mode's
earlier cases.

```sh
tools/acts.py tests/acts.json --evidence /abs/dir [--only REGEX]
```

Each row goes through `tools/mutant.py`: a unit check must fail on an
assertion, and a browser case on a `FAILED` line from `tools/native.py`, which
gets a fresh output folder for the mutant and for its control. One line per
act says caught (with the failing line), SURVIVED, or refused (its break no
longer applies). Exit 0 only when every act chosen was caught. `--only`
chooses the acts whose item number or words match. Each act's evidence is in
its own folder under `--evidence`. Run it under `heavy-run --browser` when a
browser case is chosen.

`tools/acts_anchors.py REPO CONTROL CANDIDATE` reads the act ledgers and
source from both commits. It checks quotes from both ledgers against both
source trees, so editing a ledger entry cannot hide a lost quote. It names
quotes present on CONTROL and missing on CANDIDATE, then exits 1 when it
finds any. Run it before a schema step's GitHub pair
([Landing on Dev](landing-on-dev.md#github-checks)).

## Release check: `tools/release_check.py`

The release check speaks for one commit: the HEAD of the checkout the tool lives in.

```sh
git worktree add ~/aim-worktrees/release-check <commit>
~/aim-worktrees/release-check/tools/release_check.py --out ~/aim-worktrees/evidence/release-<commit>
```

It refuses (exit 2) before running anything when:

- the checkout has tracked or untracked changes, so a result would not speak for its commit;
- any directory above the checkout is writable by anyone, such as `/private/tmp`, where `tests/test_codex_broker.py` refuses its parents;
- `--out` is relative, is not a directory, already holds files, or is inside the checkout without being ignored (`work/` is ignored), a native harness is missing, or `node` or Python cannot be run.

Then it runs, one at a time:

1. Python units: `/usr/bin/python3 tools/unit_shards.py` (`--python` to change the interpreter). It discovers the same unittest suite, prints wall time and its 25 slowest tests, and keeps file times in the step's `timing`. Hosted jobs pass `--only python-units --python-shard INDEX/TOTAL` to the release check; the measured whole-file deal, independent Node/deploy jobs, timeouts and combined count are described in [unit-shards.md](unit-shards.md).
2. Node units: `node --test --test-reporter=tap tests/*.test.mjs` (`--node` to change).
3. The deploy's refusals: the `DeployRefuses` classes of `tests/test_tools_deploy.py` and every test of `tests/test_tools_train.py`, the merged train the deploy may take in place of a summary (`-p 'test_tools_*.py' -k test_tools_deploy.DeployRefuses -k test_tools_train.`), which the outcome's "deploy refuses" check reads.
4. Every native mode, each in its own evidence directory: every mode of `tests/reader_persistence_native.mjs` (`notebook`, `duties`, `sources`, `wakes`, `header` and `health` among them), `tests/reader_openings_native.mjs`, the default and five modes of `tests/reader_native.mjs`, and the nine modes of `tests/webkit_native.mjs` that run checks again in Safari's engine, the phone check page, the New line and inviting an agent among them ([device-evidence.md](device-evidence.md)). A unit check reads the harnesses and fails when a mode or entry point is added without a step here.
5. The wake replay (below), `--repeats` times (default 1), which the outcome's wake time check reads.

One replay takes about 16 minutes, so the release check of a combined release runs it once. Two (`--repeats 2`) are needed when the summary will be compared against a rule that asks for two: an outcome's wake time check with `repeats` 2 (as `tools/pipeline/checks.json` seeds it), when the deploy measures that outcome (`outcome` in its config), or to decide whether a slower reading is real, since a measure is worse only when every run is worse than every base run (D29). The deploy refuses a summary whose replay ran fewer times than a replayed check asks, before it tells anything or stops anything, and a trial runs the replay as many times as the stopped check asks.

### Skipping what a change cannot reach: `--live COMMIT`

`--live` names the live release's commit. When no path changed between it and HEAD is one the browser modes or the wake replay could see, the release check skips all of them (every `native-*` step and `wake-replay`) and runs the units and the deploy's refusals. Those steps run a server from the checkout's code and drive it with harnesses, so the rule is kept on the paths changed, never on a label. A changed path they could see (`seen()`) is any path outside `docs/`, `tools/` and `tests/` (so any change in `web/`, `aim_next/` or `bin/` runs everything, and so does a top-level file); a file they run (a native harness, the replay, its stand-in and traffic, `tools/release_check.py` itself) and a `tools/` module those import; and any file in `tests/` except a Python unit module (`tests/test_*.py`) or node unit module (`tests/*.test.mjs`) that no harness names (`tests/reader_fixture.py` imports `test_store`, so a change to `tests/test_store.py` runs everything). Deleted and renamed paths count on both sides. When git cannot say what changed, the check refuses rather than run or skip anything. `--live` and `--only` are refused together.

The summary says what it skipped and why, in `skipped` (`steps`, `live`, `changed`, `why`: "… they were not run: N steps skipped, not passed."), and the skipped steps are not in `steps`, so no reader counts them as passed. When `--live` is given and a seen path changed, `ran_all` names those paths. The release record of such a release keeps `skipped` in its measurements beside empty browser counts.

A summary with `skipped` is not a passed release check to anything but the deploy, which reads the live checkout's HEAD and the paths changed from it to `SHA` itself and takes the summary only when that HEAD is the summary's `live` and none of those paths could be seen. Otherwise it refuses before anything is read further ("… skipped the browser modes and the wake replay beside the live commit …, but X changed since then, which they could see"). A deploy that measures an outcome refuses every such summary, since the outcome's checks read every step.

### A small fix: `--scoped COMMIT` (item 608)

A small fix deploys on a scoped run, so that a one-line CSS change ships within the hour while its full run follows. `--scoped` names the live release's commit. The release check reads the paths changed between it and HEAD and chooses the browser steps those paths touch with `tools/steps_for.py` (below), from the rules at HEAD; it then runs the units, the deploy's refusals, those browser steps, each whole (every case of its mode), and the wake replay. A scoped run never chooses the deploy's refusals or the wake replay as steps a change touches: they always run beside the units, so what a scoped run omits is only the browser steps no changed path touches.

A small fix is a change inside a bound: no path in `tools/`, `.github/` or `bin/`, not `aim_next/migrations.py`, and at most `SMALL_FIX_FILES` (5) paths changed. Item 664 requires six files to run in full. Five covers the small fixes of 16 November, which each changed one to five files (the code, its CSS, the case that reads it, its act row and its doc: `8e352290` two, `d6368026` five, `15ab867e`, `c0c6938b` and `c2a20a10` three, `904d14aa` two); the nine-file set of touches merged that morning (`eae51af6`) is a feature's run. A change outside the bound is refused before anything runs ("a scoped run is for a small fix, and …; run the whole release check"). `--scoped` is refused with `--only` or `--live`, and refused unless it names the live release's full 40-character commit in lower case (a short commit, a ref or capitals are refused before anything runs, since the deploy compares the summary's `live` with the live HEAD exactly). A change whose rules at HEAD cannot be read, or that touches a browser step this release check does not run, is refused too.

The summary says what it ran and what it did not in `scoped`: `steps` (the browser steps chosen), `live`, `changed`, `not_run` (every other browser step), `notes` (what the selection could not place) and `why`. The steps not run are not in `steps`, so no reader counts them as passed.

A summary with `scoped` is accepted by the hosted PR validator only after it independently chooses the same scope from the event base and tested commit ([scoped-ci.md](scoped-ci.md)). The deploy also accepts it, which reads the live checkout's HEAD and the paths changed from it to `SHA` itself, chooses the steps those paths touch again with `tools/steps_for.py` (the rules read at `SHA` through the live checkout's git, never from the summary), and takes the summary only when: that HEAD is the summary's `live`; the change is inside the bound; every step it chose is in the summary once, ran whole (its argument list is the harness and the step's flags, with no case filter after them: a run of one named case never counts) and passed; and the units, the deploy's refusals and the wake replay are there and passed, as for any summary. Only the browser steps it did not choose may be missing. Otherwise it refuses before anything is read further ("… ran only the browser steps a small fix touches beside the live commit …, but what changed since then touches native-colors, which it did not run"). A deploy that measures an outcome refuses every such summary, as it does a skip. A scoped summary is taken with `--known-reds` (below) as a whole run is: once the deploy has confirmed its scope, a browser step it did not run is one no changed path touches, and is not missing there.

The selection can choose no browser step for a change it cannot place (a change in `aim_next/` that no harness names, say): `notes` says so, and the units and the full run that follows are what check it. The release record keeps `scoped` (docs/releases.md) with the steps not run and `full_judgment: "pending"`; the full run on the deployed head is attached to it with `tools/releases.py attach-judgment`, as for a train (below), and the Health page says it is pending until then. A red in that full run that is the fix's own reverts it, as a train's does after its judgment.

### Choosing the steps a change touches: `tools/steps_for.py`

```sh
tools/steps_for.py WORKTREE BASE [--head REV] [--json] [--checkers]
```

prints each browser step the change from `BASE` to `HEAD` (or `REV`) touches, with its reasons, every rule read from the code at the head commit through git: the steps from `tools/release_check.py` `NATIVE_STEPS`, and for each harness its mode branches, its case-name filter, its file lists and the test modules it imports and calls. A step is chosen when a selector (`#id`, `.class`, `[data-*]`) the diff adds, removes or changes, a changed file's basename, or an element whose wiring the diff changes is read by a case the step runs; when the diff changes a control's markup or CSS and the step runs a checker that sweeps every control; when a changed file is on the step's own part of a harness's file list; when a changed test module holds a case or helper the step runs (a changed harness chooses all its steps); and when a changed tool or workflow line runs or names the step. The units, the deploy's refusals and the wake replay are not browser steps and are never chosen. A read git cannot make refuses (exit 2) rather than choosing fewer steps. `choose(Repo(root, base, head, git))` is the same choice for `tools/release_check.py --scoped` and the deploy, which reads its live checkout through its own git. Its checks are in `tests/test_tools_steps_for.py`, on small repositories in a temporary directory.

A unit check also holds every machine-read check source in `tools/pipeline/checks.json` to a step here: each is read from its own steps (`SOURCE_STEPS`) and from no other, so a check cannot be seeded that no step produces.

In the native harness most modes run in (`tests/reader_persistence_native.mjs`, `navigation` among them), every call to the browser and to its fixture has a bound, set in one place, `tests/native-calls.mjs`: 10 s for a browser command; 60 s for a screenshot, which is answered only once the browser has drawn the page's next frame and which a busy runner's GPU can hold past ten seconds; and 60 s for a fixture control, a view read from the fixture's server, and Chrome's and the fixture's exits. A call with no answer by then fails the case it is in, naming the method and the page it was sent to (`CDP timed out: Page.captureScreenshot on page creation-departure, no answer in 60 s`). It is never sent again, and an answer that comes later is dropped. A page or browser context that will not close at the end of a case fails that case the same way, naming each one (`cleanup: closing page …`), the rest of its cleanup still runs, and the next case runs in a fresh context of its own; a case that arranges such a refusal on purpose names it (`cleanupRefuses`), and it is kept on that case's record as `cleanupRefused`. A teardown step that fails is listed under `teardown` in `native.json`, which is written all the same. The step's own cases check each of these on a real browser and fixture on every run: `navigation harness a page that stops answering …` makes a page stop answering mid-call; `navigation harness cleanup refused: …` gives a case a page and a context that will not close, and the case after it finds both named and the page after them closed; `navigation harness a fixture control and a view that get no answer …` leaves a control unanswered and holds a view's read, each through the harness's own `control()` and `view()`, with the bound lowered for that one call. The teardown's bounds, Chrome's exit and the fixture's, are held by `tests/native_calls.test.mjs`.

That harness writes two lines per case to the step's log: `{"case": NAME, "started": TIME}` the moment the case starts, written synchronously so that it survives a cancelled run, and the case's result with `started` and `finished` added once its cleanup is done. A run cancelled mid-case, as a job's time limit cancels one, leaves that case's start line with no result after it, so the log alone says which case was running and since when. The release check holds every step of that harness to these lines: a step passes only when its log has, for each case in `native.json` and in its order, the start line and then that case's result as `native.json` has it with the same `started` and a `finished` no earlier, and no other case lines (`case_lines` in `tools/release_check.py`; `tools/native.py` lists what is missing as `FAILED case lines: …`). The case `navigation harness case lines: …` sees its own start line already written when it begins.

Every step runs with its own `PYTHONPYCACHEPREFIX` and log. A step passes only when it exits 0 and its own report agrees: unittest's `OK` with at least one test, TAP's `# fail 0` and `# cancelled 0` with at least one test, or a harness results file with at least one case, every case passed and the browser closed. One failing step does not stop the others, so one run shows everything; it does fail the run (exit 1), unless every failure in it is a case the quarantine holds (`--quarantine-at`, below).

A Python file partition may complete with zero tests (for example, an empty
package initializer). It still reports `Ran 0 tests` / `OK`, timings and exact
file coverage. The combined Python step requires every partition and at least
one test in total; an unpartitioned empty run still refuses
([unit-shards.md](unit-shards.md)).

Chrome for Testing comes from `--chrome`, else `AIM_CHROME_FOR_TESTING`, else the one version under `~/Library/Caches/aim-chrome-for-testing/chrome/`. It refuses when there are none or several. The WebKit modes load playwright-core from `--playwright`, else `AIM_PLAYWRIGHT_CORE`, else the one version under `~/Library/Caches/deno/npm/registry.npmjs.org/playwright-core/`; it refuses when there are none or several, or the directory is not playwright-core.

`--out/summary.json` records the commit, every step's command, exit, counts and log, and whether the checkout was still at that commit and unchanged afterwards. `passed` is true only when every step it ran passed and the checkout did not change; a run that skipped steps says so in `skipped` (above). A refused run writes a summary with `refused` and `passed: false`, unless `--out` is the reason, so a refusal never changes the checkout.

The summary also names its `tools` (3.5): the blobs of `tools/release_check.py` and of every harness, the replay tool, its queue and its traffic file, and the Python, Node and Chrome versions. The deploy compares a measure only with a rerun the same tools produced (D32).

- `--only STEP,STEP` runs only those steps. Such a summary is marked `only` and never ships a commit; trials use it. A scoped summary (`--scoped`, above) is the one run of fewer steps the deploy takes.
- `--base --cli LIVE/bin/aim-next --profile P` reads the live release's commit with the live CLI, takes its code from this repository (`git archive`, nothing written to the repository), and reruns the wake replay on it, alternating base and candidate, with this commit's harnesses and traffic. The summary's `base` holds that commit, its tools and its steps.
- `--report OUTCOME --cli … --profile P` (D35, D36) enters the outcome's release ([pipeline.md](pipeline.md#the-release)) into `checks` (its next round, held, when it is already there) and notes after every step the steps so far and the one running, which the outcome page shows beside the live release. A note that cannot be written is printed and changes nothing.
- `--quarantine-at COMMIT|event` judges the browser steps with the quarantine (below) of the policy at that commit, which must be an earlier commit of HEAD; `event` reads it from the GitHub run's event, as the Checks workflow does.

### The quarantine: `--quarantine-at`, `tools/quarantine.py`

A browser case that live fails too is quarantined (item 549): it still runs and still fails, but it does not fail the run. The list is `quarantine` in `.github/check-baseline.json`, beside the classifier's admissions, and it is always read at the event base: with `--quarantine-at COMMIT` that commit, with `event` a pull request's base or the commit a push moved its branch from (the event's `before`). That commit must be an earlier commit of the one checked, so a change can never quarantine its own reds: its own copy of the file is never read. [ci-known-reds.md](ci-known-reds.md#the-quarantine) has the rule for entering and leaving the list and what an entry holds.

Raw verdicts are never rewritten. A step whose case failed still has `passed: false`, exit 1 and the case in `counts.failed`, and the summary's `passed` stays false. Beside it, each browser step that failed or has a quarantined case gets a `quarantine` record: `cases`, each quarantined case of the step and whether it passed in this run (`null` when it did not run), so the rule to leave can be read from the runs; `held`, the failed cases the quarantine holds; `unheld`, each other failed case and why (`not quarantined`, `it failed at another stage than the one it was quarantined at`, or `its stage cannot be read: …`, for a failure whose stack names no test source line or that carries no error); and `green`. A failed case is held only when it is quarantined by its exact identity (name, phase, engine, expectedFailure), the run ended as a harness that ended on failed cases does (exit 1, its browser closed, its evidence matching its counts, its last line reached: `known_reds.ended_cases`, which the deploy's known reds use), and its failure's stage, the chain of test-source frames its stack names read at the checked commit (`ci_known_reds.fingerprint`), is the stage it was quarantined at. A run that did not end that way holds nothing and says why in `refused`. `green` is true when the step passed, or failed only on held cases. Units, the deploy's refusals and the wake replay are never quarantined.

The summary's `quarantine` says which commit it was read at (`at`), how many cases it holds (`entries`), every held case (`held`) and `green`: the quarantine was read, every step ran (the check runs each step it names), the checkout did not change, and each step passed or is green. A quarantine that was not read is never green, even when every step passed; the raw `passed` speaks for that run. The run's exit is 0 when it passed or is green, so a step with one quarantined red reports green and names the case (each such step prints a line `{"name": …, "quarantined": […], "green": …}`, and the last line names them again), and a step with any other red is red. A quarantine that cannot be read (an event with no base, as a `workflow_dispatch` run has; a commit that is not earlier; a policy git cannot show; a malformed list) quarantines nothing: `quarantine.refused` says why, and every red stays red. Without the flag nothing is read, and the summary has no `quarantine`. The deploy reads steps' raw verdicts, so a local summary held green by the quarantine does not ship a commit; a merged train's push run does, through GitHub's judgment.

The candidate Checks workflow plans PRs with complete input reachability, including
product files and new/deleted inputs (item 734). It retains mandatory units,
deploy refusals and replay and proves every omitted native mode unreachable.
Unavailable scope falls back to full. Version 2 deployment requires explicit
authenticated train evidence; a local summary alone cannot authorize it.
[scoped-ci.md](scoped-ci.md) defines this format. The local `--scoped` small-fix
format described above remains separate legacy behavior.

The Checks workflow passes `--quarantine-at event` to every shard, and its combine job keeps the whole run's `passed` raw while it writes `quarantine` (`at`, the bases the shards read, `held`, `green`) and exits 0 when the run passed or is green: every required step is present, no browser shard was cancelled, every shard's checkout unchanged, every shard read the same base, and each failed step's record is green, not refused, names no case it does not hold, and has `held` exactly its failed cases, at least one. A shard refused before running leaves a summary with no commit and no steps; its steps stay missing. Every other shard's summary must name the one commit checked. Cancelled browser jobs retain their logged results as described below. The combined summary's `jobs`, `missing_jobs` and `missing` name the planned jobs and absent results even if a cancelled job published nothing. Python's single required result needs every planned partition with disjoint files; its count is the sum of those partitions, and a missing partition leaves `python-units` missing. The plan contributes required names independently of surviving summaries.

### Browser shard minutes (item 666)

The plan deals browser steps largest first onto the lightest of four shards,
using `.github/check-weights.json`. Each weight is the maximum finished step
time from Checks runs 44007172971, 44044963750 and 44099688612 (17 November's
brief, consecutive step-result timestamps); `sources` lists each step's run
and minutes. The cancelled run contributes only steps it finished. The 48
browser steps total 200.9 minutes and deal to 50.3, 50.2, 50.2 and 50.2,
within five minutes of the 50.225-minute even split. `native-reading`,
`native-rail`, `native-webkit-reading` and `native-compose` each have their own
shard. A fifth long step goes onto the lightest shard when its turn comes:
with only four shards, some long steps must then share one (today
`native-webkit-rail` shares with `native-compose`). Ties retain step order and
choose the first lightest shard, making a plan reproducible.

The same deal accepts a scoped selection or a small fix's selected browser
steps; the selection owns which steps run, and the weights own where they run.
Empty shards are omitted. An unmeasured step takes the upper median of all
measured weights (1.1 minutes today), or 1 minute with no measurements. That
keeps it in the run without treating an unknown duration as zero; update its
weight from the next full run.

Each browser matrix entry carries its `minutes`, `timeout_minutes` and
`timeout_source`: the ceiling of the longest dealt total plus half,
`ceil(longest * 1.5)`, or 76 minutes for today's full selection. The runner
reads that matrix field; a scoped selection recomputes it. Python partitions,
Node and deploy refusals use their measured limits
([unit-shards.md](unit-shards.md)); wake replay keeps 45 minutes. These
eleven jobs can queue under an account's concurrent-job cap.

The combined summary's `required` includes both the plan's steps and those
named by the shard summaries. Every planned step with no result is named in
`failed` and printed as `missing`, including every unreached step of a cancelled or
refused shard, even when surviving summaries name only their own steps. A
missing step makes both raw and quarantine verdicts red. The deploy still
checks the required step inventory independently. The next merged train's
full run is the wall-clock acceptance: all four browser jobs must finish
inside their derived limits and within five minutes of an even split.

When a browser job is cancelled at its limit, combine uses GitHub's
[workflow-job log API](https://docs.github.com/en/rest/actions/workflow-jobs#download-job-logs-for-a-workflow-run)
to recover completed step records even if the job never uploaded an artifact.
It lists only this run's current attempt, matches the job to the plan and event
head (a PR's head differs from the tested merge), and records the tested commit
separately. Only completed `name/exit/passed/counts` lines are kept. Each recovered
result retains those values and carries `shard`, `cancelled_at`, `github_job`,
`logged_at` and `result_source: "github-job-log"`. If the artifact also has that
result, the two must agree and the result appears once. `cancelled_shards` in
the summary and provenance names the job, cancellation time and recovered steps.
The cancel time is the log's cancellation event, falling back to GitHub's job
completion time when that line is unavailable.

Recovery also works when no sibling has a finished summary: all other artifacts
may be absent or contain only refusals. Combine still writes the recovered
results and the plan's complete missing-step inventory. With no receipts it
names the event commit for diagnostics, leaving the merge tree and parents
unknown; it never substitutes the event's PR base for a Git-read parent. With
no finished summary it claims no unchanged checkout and both verdicts stay red.
If no job times are available, the summary's start and finish times are null.

Train 33 (44099688612) supplies the regression: two failed and four passed
results survive, while its ten unreached steps stay missing. Unavailable logs
leave every unrecovered step missing and name `log_error`; a job from another
run, attempt or plan is refused. Cancellation keeps raw and quarantine verdicts
red even after the last step result: it cannot prove the shard finished or its
checkout stayed unchanged. Recovered counts are diagnostic evidence, never a
release sample or an independent release verdict. This changes the producer
only; the protected validator and deploy retain their own completeness checks.

`tools/quarantine.py count` prints the number of quarantined cases, one plain number, from this checkout's policy, or `--at COMMIT` (a ref works) from that commit's: the board reads it. A malformed list prints no number and exits 2. `tools/quarantine.py passes SUMMARY…` prints, for each quarantined case, in how many of those summaries its whole step ran with the case in it and in how many of those it passed (`10 of 10  native-colors | …`), from each step's `quarantine.cases`.

### The wake replay: `tools/wake_replay.py`

`tools/wake_replay.py run --file tests/fixtures/replay/wake-2026-11-05.json --out DIR --code CHECKOUT` replays a captured window of traffic against a fresh copy running CHECKOUT's code: the server, the effects runner and the wake broker, with each routed agent's queue a stand-in (`tools/wake_standin.py`) for the codex app-server that records when each hint arrives. It posts the file's messages on their schedule, with idle gaps longer than 5 s cut and turns kept, reads each agent's work when its wake comes (after the turn the file keeps for it, if any), and writes `replay.json`: per agent the median time from a commit to its wake reaching the queue, the wakes and the offsets of any message whose wake never came (lost, which fails the reading). Everything runs in a temporary directory removed afterwards, and every child is started and waited on by PID.

`tools/wake_replay.py capture --db BACKUP --from ISO --to ISO [--limit N] --out FILE` writes such a file from a read-only copy of a backup: who wrote to whom and when, the topics' participants, the routed agents and any hosted turns, with people named `person-N` and no words. The record keeps no turn spans for broker-routed agents, so the committed file has none: its replay measures the commit-to-queue time with every wake read at once.

For development, `tools/native.py --out DIR STEP [CASE_FILTER]` runs one native step (`journal`, `live`, `colors`, `openings`, `reader-keyboard`, `webkit-device`, ...) and lists each failed case with its most common failure kinds. It takes `--playwright` as the release check does.

## Tool check: `tools/tool_check.py`

A release candidate's changed skills and tools run their own checks before the
candidate is judged ([skills-and-tools.md](skills-and-tools.md)). In the train
flow it runs in the train's worktree after the squash and before the train's
pull request opens; for a local release, before `release_check.py`. It speaks
for HEAD of the checkout it lives in:

```sh
tools/tool_check.py --cli LIVE/bin/aim-next --profile /abs/agent.json --out /abs/new-dir \
  [--items /abs/items.json] [--python P] [--node N]
```

`--cli` and `--profile` are the live release's agent CLI and an agent profile
on the tools' home outcomes; `--items` is the train's items,
`[{"item": N, "approved_head": SHA}]`.

- **Refused (exit 2)** before anything runs or is written, with one line naming
  the first problem: a checkout with tracked or untracked changes; an `--out`
  that is not absolute, not new and empty, or inside the checkout and not
  ignored; a live commit the live CLI cannot read or that is not an ancestor of
  HEAD; records git cannot read at either commit, or any record at HEAD (or
  the live commit) the parser refuses, each problem listed; a changed tool's
  home the actor cannot record in; a tool that would go back with no
  `--items`, or while the live code has no `tool.record`.
- **What changed**: the ids whose content id differs between the live commit
  and HEAD, a record on one side only included.
- **Each round** runs every changed tool's check once, in a fresh detached
  worktree of the round's exact commit outside the checkout, with its own
  `PYTHONPYCACHEPREFIX` and a log in `--out/logs`:
  `python -m unittest discover -s tests -p test_x.py -v` (the form the act
  ledger and the release check use, so `tests/` is on the path) or
  `node --test --test-reporter=tap tests/x.test.mjs`. It passes only by
  `release_check`'s counters, with exit 0 and at least one test; a run that
  counted nothing, or could not run, is `counted_nothing`, never a pass. No
  timeout and no retry.
- **Going back**: each tool that did not pass has every path its record names,
  at either commit, set to its live content (or removed when the live commit
  has none), in a tree built through a private index without touching the
  checkout. Act rows in `tests/acts.json` new since the live commit whose break
  or check names a restored path leave the ledger as text, and rows the
  candidate lost on those paths come back. The items whose change (from their
  merge base with the live commit to their approved head) touches a restored
  path are taken back. The commit carries HEAD's author, committer and dates,
  so the same input makes the same commit, and its message names the tools,
  what each check found, and `Train-Item: Revert N` for each item taken back,
  with no `Pipeline` trailer.
- **The next round** runs, on that commit, each still-new tool's check and,
  once no still-new tool fails, each tool that went back's live check. A
  still-new tool that fails there goes back too; a tool whose live check fails
  there stops the release.
- **Stopped (exit 1)**: "Act ledger's check fails with it at its live version
  too: something else in this release breaks it". Nothing is recorded and no
  commit is made.
- **Recorded**: every `back` run, then each tool that went back's `live` run
  at the final commit, then the passing runs of tools that stayed new, through
  `tool-record`; each `back` row opens its topic. A refusal stops the step
  (exit 2) before the checkout moves, and running it again records nothing
  twice and makes the same commit.
- **Goes on (exit 0)**: only after every record, the checkout is
  fast-forwarded to the final commit. `summary.json` in `--out` names
  `head_in`, `head_out`, the rounds, each run, the tools that went back
  (`back`), `items_back`, `restored_paths` and what was recorded. The train
  opens at `head_out` and lists only the items not taken back.

The step never runs a check for a tool that did not change, nor any other
outcome's checks. Its checks are in `tests/test_tools_tool_check.py`, on real
git repositories in a temporary directory with the live CLI as a typed
stand-in; its bridge to the real live CLI (`LiveCli`: the views it reads and
`tool-record`) is checked in `tests/test_agent_verbs_tools.py`, against the
real `bin/aim-next` of a copy of the code.

## Start line: `tools/start_line.py`

Before a build starts, its builder says in one line what it will build, written
against the surface the item touches as it is that minute, and the outcome's
owner can correct it before the work goes the wrong way. The record is kept in
Theseus itself: each line is a message, the operation that posted it names the
item's revision (and the reply it answers), and the owner's answer is their 👍
on it or what they write under it.

The default, named here and on every line: a start line is a notice with a
default. Under every line stands the
sentence

> a 👍, or nothing by H:MM, builds it as written; anything you write, I rewrite the line and post it again

where H:MM is that post's window end, in Pacific time. The window is 15
minutes (`--window` changes it): the item's sources set no length, and 15
minutes is the time after which a default the owner was told of stands, on
the owner's standing rule for calls. The window runs from the minute the
line is posted: the clock is read after the writer
returns, just before each post, never when `open` started, so a writer that
takes longer than the window never posts a line whose window is already
over, and each line posted again in one `open` run states a window from its
own post. The end is the post's time and the window, rounded up to the
minute, so the time stated is never earlier than the end. The tool never
decides what a word means: the owner's 👍 on the newest line, or that line's
window ending with nothing written under it, builds it as written; anything
they write is a correction, worked into the line by the writer and posted
again with the window restarted. The one thing it tells apart is a dissent
(below), which is a correction with no words to work in.

```sh
tools/start_line.py open OUTCOME N --topic TOPIC --cli LIVE/bin/aim-next --profile /abs/agent.json --surface LIVE \
  [--user-facing] [--every-feature] [--owner-decides] [--window MINUTES] [--now ISO] -- WRITER [ARG...]
tools/start_line.py cut OUTCOME N --cli LIVE/bin/aim-next --profile /abs/agent.json [--now ISO]
```

`--now` is the time, ISO 8601 with its offset, fixed for every read of the
clock in that run; left out, the clock is read at each post (and once by
`cut`). Both verbs take it, so the window is read against a time passed in.
The coordinator leaves it out: with it, a slow writer's time is not counted.

`open` runs when a build slot opens for item N: after its piece enters Build in
TOPIC and before its builder starts. WRITER is the headless brief-writer, any
command: it runs in the live checkout (`--surface`, a git checkout), gets on
its stdin the item's title, words and where it came from (each message's
words, each note), reads the page, view, command or tool the item names as it
is now, and prints one line of at most 300 characters. Anything else (a
failed exit, nothing, a second line, a longer line) is refused (exit 1) and
nothing is posted. A message the item came from that its author has open in
Edit is held from agents without its words: it is never given to the writer
as a message with no words, so `open` answers exit 2, runs no writer and posts
nothing, and the next `open` once the edit is saved or left writes from it.

The line is posted in TOPIC, about item N (`--subject item:N`), with the
sentence under it, then a sentence naming the item and the window's end as
an ISO time with its offset ("Its window ends 2026-11-16T16:36-08:00."),
which the cut reads back. The brief is written for every build; who is told
is one rule:

- to the owner, as a tell, when the item is theirs: they raised it, or one of
  the messages it came from is theirs. An item someone else raised from
  someone else's message is not theirs.
- to the owner when `--owner-decides` says the build holds a product decision
  they own;
- to the owner when the `--every-feature` switch is on and `--user-facing` says
  the build is a user-facing feature;
- otherwise to nobody: it is kept with the item's work, and the owner is not
  told ("Kept with the item's work; the owner is not told."). It still
  carries the sentence and its window, and should the owner write under it,
  the line worked again goes to them.

One operation per revision of the item's words: `start-line-OUTCOME-N-REV`,
where REV is the first twelve hex digits of the sha256 of the item's title, its
words and its sources, every one of them (the item's record, not the first 32 a
page of the pipeline shows). A move of the item is not a new revision, so it
never asks again; a new title, new words or a new source are, so they get a
new start line, and the cut never reads the answer to the item without that
source as the answer to the item with it. Before
the writer runs, `open` reads that operation: a start line already recorded is
answered as it stands (`posted: false`) and the writer is not run, so a retry,
a regenerated piece or a second slot never asks the owner twice. The post is
sent as a request of its own, not saved in the CLI's outbox, so nothing saved
can stand between a refusal and the next try: a post Theseus did not record
(busy, exit 2) asked nobody, and the next `open` writes and posts it; one
Theseus refused and recorded (a topic the poster may not write in, exit 1)
asked nobody and spent its operation, so the revision's next one takes the
line (`REV.2`, then `REV.3`), and both verbs read them in that order. Two runs
racing on one revision record one line: Theseus refuses the second post as a
different payload under the same operation (`OPERATION_PAYLOAD_MISMATCH`), and
the second run answers with the line recorded (`posted: false`).
Operations are the poster's own, so the coordinator opens every start line.

Then `open` works in what the owner wrote. Every message of the owner's in
the start line's dossier after it, whatever its words and however many
lines, is a correction. The dossier is the line's reply
thread: the replies under any start line of the revision, and the replies
under those, to any depth, so his reply under his own reply, or under a
member's message in the thread, counts. His plain top-level post in the
topic, or his reply under a message outside the thread, is a new matter and
is not read. A correction with words: the writer is given the item as before, the newest line and
the reply word for word, and prints the line as it should now read (the line
unchanged, if what they wrote changes nothing; that is the writer's call). It
is posted again in the line's topic as a reply to theirs, to the owner as a
tell, with the sentence and a window restarted from its own post. Each such line
is its own operation, `start-line-OUTCOME-N-REV-re-REPLY`, one per (revision,
reply answered), so a retry finds it and never posts it twice, and the
revision's lines and the replies they answer are found by those operations,
never by their words. Replies are worked in oldest first, each into the line
the one before it made; a reply written under an older line once a newer one
stands is worked into the newest. A reply its author has open in Edit is held
from agents without its words: `open` answers exit 2 and runs no writer for
it until they save or leave the edit. Only the owner's replies count; another
member's words under a line are worked into nothing.

A dissent is a correction: a reply with no
letter or digit that holds a dissent mark, 👎, ❌, 🛑, ⛔ or 🚫 (with any
skin tone or variation selector). It has nothing to work in, so no writer
runs: the newest line is posted again as it stands, under the reply, to the
owner, with its own operation as any rewrite, and with

> say what to change

between the line and the sentence. Nothing builds until the owner's 👍 on
that line or its new window's end. Every other reply keeps the shape of
codex #6643, any text a correction: a reply with no letters and no dissent
mark (a typed 👍, a "?") is given to the writer like words and posted again
with the sentence alone, and a 👎 beside a letter or digit ("👎 not the reel
page") is words for the writer. A typed 👍 is not the owner's 👍: only the
reaction on the newest line builds before its window ends.

`cut` reads the item's current revision from Theseus: its start lines and the
dossier under them, page by page through the topic from the first line on, so
an answer after a hundred other messages is still read. It builds only from
the newest line:

- a reply of the owner's that no line works in yet (any words, held in Edit
  or not): no build, exit 1, naming the reply; `open` posts the line again
  with it;
- the owner's 👍 on the newest line: `thumbs-up`, the line built as written,
  before its window ends; a 👍 on an older line, or anyone else's, counts for
  nothing;
- the newest line's window over, with nothing written under it:
  `window-ended`, the line built as written. The end of an older line's
  window starts nothing once a newer line stands;
- otherwise no build, exit 1: "waiting until H:MM", the newest line's end.

The cut posts nothing. With no start line for the item's current words (none
was opened, or its words changed since) the cut is refused: open one first. A
later preview posted as a reply to the start line is recorded against the
same revision.

Each verb prints one JSON object: `item`, `revision`, `operation_id`,
`message_id`, `topic_id`, `owner`, `brief` (the newest line) and
`window_ends`; `open` adds `owners_item`, `to_owner`, `posted` (the first
line, and `surface_commit` when it posted) and `rewrites` (each line it
posted again: `reply`, `message_id`, `posted`, `dissent`, and
`surface_commit` when it posted one the writer wrote); `cut` adds
`answer` and `lines`. Exit 0 done, 1 refused or waiting with one line on
stderr and nothing posted, 2 Theseus could not be read or did not record the
post, which is never read as "nothing there".

It is a tool with its own record (`skills/start-line.json`), homed in the
outcome it serves, so its check, `tests/test_tools_start_line.py`, runs in the
tool step when it changes. The check runs the tool through the real
`bin/aim-next` of this checkout against a temporary instance, with a stand-in
writer. Launching the writer, and when a slot opens, are the coordinator's
own: it calls `open` from its slot opening, puts `cut`'s brief in the build's
brief, and keeps the `--every-feature` switch.

## Deploy: `tools/deploy.py`

Ordinary changes land through the landing machine. Schema changes take the judged path. See [Landing on Dev](landing-on-dev.md).

```sh
tools/deploy.py --config INSTANCE/deploy.json --release-check EVIDENCE/release-SHA/summary.json SHA EVIDENCE_DIR \
  [--release N] [--live-since TIME] [--no-items] [--known-reds FILE] [--dry-run]
tools/deploy.py --config INSTANCE/deploy.json --train TRAIN.json MERGE_COMMIT EVIDENCE_DIR [--release N] [--live-since TIME] [--no-items] [--dry-run]
```

The deploy ships only a commit that was checked: one the release check passed, or the merge commit of a train merged into the release branch, which GitHub judges (below, "A merged train"). `SHA` must be the full 40-character commit, and the summary must name that commit, or another full commit whose tree, read from the live checkout's git, is `SHA`'s (below, "A merged head its pull request's run judged"), show every required step passed and the checkout unchanged during the run. A summary that skipped the browser modes and the wake replay (`--live`, above) is taken only for a change whose paths since the live HEAD, read by the deploy itself, none of them could see, and never with an `outcome`; `00-release-check.json` keeps its `skipped` words. A small fix's scoped summary (`--scoped`, above) is taken only when the deploy, choosing the steps the change touches again from its live checkout, finds each of them run whole and passed and the change inside the small-fix bound, and never with an `outcome`; `00-release-check.json` keeps its `scoped` words. A summary that is unreadable, of a commit with another tree or one git cannot read, or of a checkout that changed is recorded in `00-release-check.json` and refused before anything else is read. One of this commit whose steps failed is measured first (below) and refused after the checks, before anything stops, unless every failure in it is a known red (below). Run it from the release-check worktree at `SHA`, so the deploy's list of required steps is that commit's own.

With `outcome` in the config, the deploy measures that outcome's checks before anything stops. It reads the local summary when supplied and runs the paired release speed checks when configured ([targets.md](targets.md#what-got-worse)), as `reporter_profile`'s actor through the live CLI: `02-checks` reads the checks, live baseline, allowances, fix topics and release piece (`checks OUTCOME --live SHA`) and refuses a reporter who is the coordinator or not a member, and, when a check reads a replayed measure, a summary whose `base.commit` is not the live head ("the replay was measured beside …, but release N is live; run the release check again"); `02-worse` posts each worse check into its open fix topic or starts one (`post … --operation fix-post-CHECK-SHA12`, `start … --operation fix-CHECK-SHA12`); `02-run` writes the run with `bin/aim-next-admin record-checks --as REPORTER` and notes "Held: … got worse." on the release piece. The verdict follows: anything worse refuses first, then a summary that did not pass. When the pipeline has a separate Deploy stage, after `02-release` the `03-stage` step moves the outcome's release, the one `02-checks` read ([pipeline.md](pipeline.md#the-release)), from `checks` into `deploy`; its gate reads the readings `02-run` linked to that piece, whatever commit the piece was combined with (or none). When the live code keeps no outcome checks, `02-checks.json` says so and keeps the run, which the checks import writes from the release record.

Before stopping anything it also works out the release records it will write (docs/releases.md) and writes them to `02-release.json`. This release's record holds the pipeline items named by `Pipeline:` trailers (the last paragraph, as git reads trailers) in every commit from the live HEAD to `SHA`, merges included and oldest first; each commit and the items it named; the release check's counts; and the release number, one past the latest release. The latest release is found from what the system keeps, so the number is never typed:

- The live instance's records.
- The records the repository keeps at `SHA` in `tools/pipeline/releases/` (releases recorded afterwards, such as 18 and 19), when they are this instance's: it records one of them, or, while it records none, the newest is the live HEAD or one of its ancestors. Those it lacks are written into the instance first, under `before` in `02-release.json`, below or above its own. Together with the instance's records they must be one line: numbers one after another, one commit per number, each commit after the one before; otherwise the deploy refuses.
- When the latest record's commit is not the live HEAD, releases went live without their records (a deploy stopped after the restart, or one was finished by hand). Each commit a server run record (`launch.json`) started after the latest record's commit is one, recorded in the order they started, each at the first time a server started it, so a restart at the same commit is not a release of its own. Its items are those named from the commit before it. The live HEAD is the last; when no run record started it, `--live-since TIME` names when it went live, and the deploy refuses without it. A live HEAD that does not descend from the latest record's commit is refused, and so is a run record that started a commit neither before the latest record's commit nor on the way to the live HEAD, or that started a commit after one it comes before: the releases since the latest record are then recorded by hand (docs/releases.md).
- Only when nothing kept places the live HEAD does `--release N` name the number, which is then the instance's first.

A deploy of the live HEAD itself is a restart: it ships nothing, so it needs neither `--no-items` nor `--release`, and it writes no record of its own, only those the instance lacks (above). `02-release.json` then holds `"record": null` and `restart_of`, the release the live HEAD is (null when nothing records it). Running a deploy again at a commit that went live without its record is such a restart, so that commit is recorded once, from its server's run record.

It refuses, still before stopping anything, when a `Pipeline` trailer does not name item numbers; when no commit names an item, unless `--no-items` says the release ships none; when whether the live code keeps release records, the live release records, those the repository keeps, the commits and their trailers, a server run record, or whether one commit comes before another cannot be read; when a record names an item an earlier release shipped; when `--release` is missing where it is needed or does not follow the latest release, or is given to a restart; when `--live-since` is missing where it is needed or given where a run record already says, or where the live HEAD is recorded; when one commit would be two releases; or when any record would not pass the store's own checks.

When the live database and candidate use the same schema, the deploy uses the
deployed code and bound server profile to back up while HTTP still serves. SQLite
copies in 64-page steps with a 20-second copy deadline. A retryable
`DATABASE_BUSY`, or deployed code that predates the deadline, takes the stopped
backup path. A different schema always takes the stopped backup path. After
the online snapshot, deploy rechecks the checkout, process identities and
applicable release and runner guards. A refusal before the server stop removes the
bundle that attempt created.

`04-backup.json` records the backup mode, any fallback reason, and the
seconds from the online SQLite snapshot to the server stop. Writes in that
interval remain live. Restoring that bundle brings back the earlier snapshot.
Attachment removal can return retryable storage busy while the snapshot
holds its shared lock. `07-server.json` records `unreachable_seconds` from
sending the server its stop signal to reading the new server's ready line.
The five-release downtime check uses these readings.

A deployment that restarts the runner stops it before the server, by the
PIDs their own run records captured, waiting on each exit. The runner runs under its supervisor (`bin/aim-next-runner supervise`, see [effects-runner.md](effects-runner.md)), so the deploy stops the supervisor, which passes the stop on and exits after its runner; a bare runner started before supervision is found and stopped directly. A runner is found by its own arguments (`aim-next-runner --profile … --runner-id … --routes …`), however its interpreter and checkout path are spelled, so one a killed supervisor left behind is seen and refused. It takes any stopped backup with the code that wrote the database, fast-forwards the live checkout to `SHA`, runs `bin/aim-next-admin migrate`, restarts the server and waits for its ready line, restarts the runner under its supervisor and waits for the runner to acquire its guard, and then checks the reader, `/api/bootstrap` and the CLI. It writes each record to `release-N.json` in `EVIDENCE_DIR`. When the reader answers 200, the CLI exits 0 and both processes are still running, it writes the records into the instance in order with the new code's `bin/aim-next-admin record-release`, this release's stamped with that moment, and keeps them and each write's result in `11-release.json`. A release that does not verify is not recorded: the refusal says the commit is live and gives the commands that record it once it works (the next deploy also records it, from its server's run record). A record the instance refuses stops the deploy with the release live, and nothing after it is tried; the refusal gives the commands for it and every record after it, which are safe to run again. Each step writes `NN-step.json` into `EVIDENCE_DIR`, and the first failure stops the run (exit 1, `refused: <why>`). It refuses before stopping anything when the live processes are not exactly one server and at most one runner (a supervisor with at most one runner of its own, or one bare runner), matching their run records, or when the live checkout has tracked changes or `SHA` is not a fast-forward of its HEAD. It also stops after the stop step if a runner was running and did not end with `"status": "stopped"`: a paused runner needs a deliberate resume. `--dry-run` writes `00-release-check`, `00-plan`, `01-live`, `02-checkout`, `02-checks` (with an outcome) and `02-release` and leaves running processes and Core records unchanged: it posts nothing and writes no run. Hosted source preflight may populate the private source cache. It exits 1 when a check got worse or the release check has not passed, after showing the live processes, checkout and checks.

If a reader still holds the shared authority lock after the stop, deploy retries only
`migrate` and only on exit 75 with a retryable `AUTHORITY_BUSY` response. It waits
up to half a second between attempts. The 30-second window starts before the first
attempt and limits new starts. An in-flight migration always runs to completion.
Each attempt appends its exit code, stdout and stderr to `06-migration-attempts.jsonl`
before any wait. Only the terminal result appears in `06-migrate.json` and the
`06-migrate` output line. Exhaustion, malformed output and other failures leave
both services stopped.

The restarted server serves the new release as a new build (`aim_next/web_build.py`). A page a person opened on the old release keeps its modules until its next move, which loads the place on the new build, or, while its writing is not yet safe or has changed as the move waited, stays and says "Theseus updated." with Reload ([rails.md](rails.md#one-build-per-document)). A page loading as the server restarts, its `index.html` from the old server and its modules asked of the new one or of none, loads afresh on the new build, or says it could not open the page, with Reload; it does not stay blank.

After a new release verifies and its records are written, the deploy fast-forwards the config's `release_branch` on the live checkout's `origin` remote to the shipped `SHA`. It fetches that exact branch to read its old head and refuses if that head is not an ancestor of `SHA` (or the branch cannot be read). The push uses an explicit `--force-with-lease=refs/heads/BRANCH:OLD_HEAD` as a compare-and-swap: the remote must still name that exact fetched head. Together with the ancestry check this permits only a fast-forward; no unconditional force or `+` refspec is used. It never creates a missing branch, including one deleted between fetch and push. Any intervening move, including a rewind or a move within the shipped history, refuses rather than overwriting the operator's change. It then reads the exact branch back with `git ls-remote`, not a local ref: success requires that read-back to equal `SHA`, including when the branch was already there. `12-release-branch.json` keeps `branch`, `remote`, `old_head`, `new_head`, `read_back`, `moved` and `success`, and any refusal with the git results. A failure exits 1 with the verified release still live and its immutable release record kept. A new release with no `release_branch` writes that the branch was not moved and why; no branch is guessed. A dry run, a refused or unverified deploy, a failed release-record write, and a restart of the live commit never contact or move the remote branch.

The record is written after the verify, not before the stop, because it states that a commit is live: before the restart the new code, its schema and its admin verb are not there yet, and a deploy that fails after stopping has not put the release live. Everything the records need is read and checked before anything stops. A release that goes live without its record is not lost: the next deploy finds that the live HEAD is not the latest record's commit and records it first. The remote branch result is separate deploy evidence, written after the release record, so a branch failure cannot change the record of what went live.

A verified hosted runner uses a private source snapshot under the instance's
`runner-sources/COMMIT`, recorded by `run-runner-NN/source.json` and its route
input hashes. Before an outer launcher waits for seats, it must call
`deploy.runner_policy(config, candidate_sha)`: only `kind: restart` needs that
boundary. This preflight prepares and verifies any restart source before
either process stops; it may populate the private source cache on a dry run,
while running processes and Core records stay unchanged. A missing host takes
the start path. A compatible candidate changes no tracked file under `aim_next/`
or `bin/`, or `tools/runner_runtime.py`, keeps the schema and startup inputs,
and leaves the verified runner/supervisor alive. The deploy stops only HTTP
and skips migration. It rechecks the same process identities and Core owner
with an unexpired lease. Missing legacy pins use the full-stop path once;
unverifiable pins or ownership refuse. Genuine Stop still interrupts the
hosted turn. See [Codex hosting](codex-hosting.md).

### A merged train: `--train FILE`

The deploy checks the full diff from the actual live predecessor, including any earlier merge that has yet to deploy.

A train is a pull request that merges approved heads into the release branch the config names (`release_branch`, on GitHub). GitHub's hosted runners judge it: the Checks workflow produces the evidence and the Verdict check reads it. For an ordinary item the hosted judgment comes after the merge, so the deploy takes the merged train in place of a local release check, and its record says the judgment is pending until it lands. `FILE` is an absolute path to a JSON object:

```json
{"pr": 31, "merge_commit": "FULL_SHA", "merged_tree": "FULL_TREE", "kind": "ordinary",
 "items": [{"item": 481, "approved_head": "FULL_SHA", "review": "m-… or the review round"}],
 "hosted_run": null,
 "judgment": null}
```

`kind` is `ordinary` or `judged-first`. `hosted_run` is the id of the Checks run on the merged head once GitHub lists it, or `null` until then: the deploy never waits for it. `judgment` is `null` or `{"producer_runs": [RUN_ID], "verdict_checks": [CHECK_RUN_ID], "audit": "m-…"}`: the workflow runs that produced the evidence, the check runs that gave the verdict, and the message that audited them.

Before it lists a process, the deploy reads each fact again, from the live checkout's git and from GitHub through `gh api` (GET only, `repository` in the config), and refuses at `00-train`, with one line naming the first fact that does not hold or could not be read ("train: …; nothing was stopped"). A read that fails refuses: it is not an answer.

1. The file is well formed: exactly those keys, a pull request number, full object names, at least one item with its approved head and review.
2. `SHA` is the train's `merge_commit`: the deploy ships the merge commit, nothing else.
3. The merge commit is on `release_branch` as GitHub holds it now: GitHub's compare of the merge commit with the branch (`repos/REPOSITORY/compare/MERGE...BRANCH`) says the branch's tip is the merge commit or follows it (`identical` or `ahead`, none behind), with the merge commit as their merge base. The live checkout's `refs/remotes/origin/BRANCH` is not read: it is only what its last fetch saw, so a branch force-pushed since then without the merge would still seem to hold it. The merge commit itself must be in the live checkout (fetch it before the deploy), or reading its tree refuses.
4. Every approved head is the merge commit or one of its ancestors.
5. The merge commit's tree is `merged_tree`.
6. The merge commit is the pull request's own merge: it has two parents, and GitHub's `pulls/PR` says the pull request is merged into `release_branch`, names this commit as its `merge_commit_sha`, and names the commit's second parent as the pull request's head. A commit that only carries the merge's message, or the branch's tip copied in after another pull request merged, is refused.
7. When `hosted_run` is given, GitHub lists that run with the merge commit as its head. Its status and conclusion are recorded as GitHub gives them at the deploy.
8. An `ordinary` train changes none of the deploy tool (`tools/deploy.py` and every `tools/` module it loads: `tools/release_check.py`, `tools/known_reds.py`, `tools/releases.py`, `tools/train.py`, `tools/checks.py`, the host-source policy `tools/runner_runtime.py`, GitHub's classifier `tools/ci_known_reds.py` with its input-read audit `tools/ci_input_reads.py`, which the known reds reuse, the release check's quarantine `tools/quarantine.py`, and the selection of the steps a small fix touches, `tools/steps_for.py`), the files that classifier requires to equal the event base (those modules and `tools/ci-input-reads.json`), the controller (`.github/`) or the service's data migrations (`aim_next/migrations.py`, where every schema step is a row of `STEPS`), read as the paths that differ between the live HEAD and the merge commit, so an earlier train merged but not deployed counts too. `tests/test_tools_train.py` reads the modules the deploy loads and the classifier's pinned files from the code itself, so one that starts being loaded is guarded or that test fails. The service's own modules (`aim_next/`, apart from its migrations) are what trains ship, and are not guarded. Such a train is `judged-first`. An ordinary train's `judgment` may be `null`; when it is given, each run and check must be completed and name the merge commit as its head.
9. A `judged-first` train comes with its judgment: every listed run and check is completed and names one head, a parent of the merge commit whose tree is the merge commit's. Each conclusion is recorded as GitHub gives it, beside the audit that read it, whatever it is (train 1 merged with the App check red, on its audit).

Set `"ordinary_group": true` when the ordinary train combines two independently
approved pieces. List those items once each and in approval order. Before a
new release, the first merge parent must be the Live predecessor and the
merge must preserve the pull request head's tree. The pull request head must
join the two approved sources in order. Release planning checks each source
history for its own approved item and refuses a source that claims or
reverts the other group's item. It verifies the final merge's Pipeline
trailer and keeps approval order even when Git lists the source claims in
a different order.

`tools/base_move.py` validates an explicit version 4 `base_move` record when the live base has moved.
It binds the PR head, tested merge, controller-produced App Verdict and audit records for every original red.
It requires a passing own-case run per engine at the assembly before reusing judgment for its different tree.

An explicit `source.continuation` reference selects an authenticated version 1 original-run and scoped-completion envelope.
The validator matches runs, attempts, Git trees, artifact digests and review; the original results and completion must account for the required inventory.
Missing or mismatched evidence refuses; a merged train passes its validated merge context.

`tools/ci_known_reds.py` matches failure identities and fingerprints against the policy at the event base.

The deploy prints one line for the train and writes what it read to `00-train.json`. The live HEAD the paths were read from must still be the live HEAD when the deploy reads the checkout again before stopping anything. Everything after that is unchanged: the processes, the checkout, the release plan, stop, backup, fast-forward to the merge commit, migrate, restart and verify, then the record. The train can run [release speed checks](#release-speed-checks) before stopping. Checks that require a local summary and `--known-reds` still require `--release-check`.

The release record keeps the train in `measurements.train` ([releases.md](releases.md#the-record)), the steps beyond the live policy as any deploy does, and none of a release check's counts, so it never claims a local check passed when none ran. An ordinary train's `judgment` there is `"pending"` beside its `pr`. When the hosted judgment lands, attach it:

```sh
tools/releases.py attach-judgment RELEASE --config INSTANCE/deploy.json --runs RUN_ID[,RUN_ID] --checks CHECK_ID[,CHECK_ID] --audit m-…
```

It reads the release's record through the live CLI and refuses unless the record says its judgment is pending (an ordinary train's hosted judgment, a merged head's deployed on its pull request's run, below, or the full run of a release deployed on a scoped run, above); reads each run and check from GitHub and refuses unless each is completed and names that release's commit as its head; and attaches the judgment, each conclusion as it is, through `bin/aim-next-admin attach-judgment`. The judgment is a fact beside the record, written once; nothing else in the record changes.

### A merged head its pull request's run judged

A run on a tree already judged is never waited for. A train's pull request runs the Checks workflow on GitHub's merge of it, a commit that is neither the pull request's head nor the merge commit the release branch gets, and the run's whole summary (its `release-check` artifact) names that commit. When the merged head's tree is that commit's, nothing the run checked has changed, so the merged head deploys on that run, and its own push run attaches to the release record afterwards. The train's deploy step:

1. Name the judged run: `RUN_ID`, the pull request's last completed Checks run, and `JUDGED`, the commit its summary names. Download every artifact of it: `gh run download RUN_ID -D EVIDENCE/run-RUN_ID`. That keeps each artifact in a folder of its own: the whole-run summary in `EVIDENCE/run-RUN_ID/release-check/`, and each shard's summary and step evidence in `EVIDENCE/run-RUN_ID/check-N/` beside it, where `--known-reds` reads a failed step's evidence (below, "Known reds", 5). The whole-run summary alone (`-n release-check`) keeps no step evidence, so known reds refuse it.
2. `JUDGED` must be in the live checkout's git (fetch it before the deploy), or reading its tree refuses.
3. Deploy the merged head on that run:

   ```sh
   tools/deploy.py --config INSTANCE/deploy.json --release-check EVIDENCE/run-RUN_ID/release-check/summary.json MERGED EVIDENCE_DIR \
     [--known-reds FILE] [--dry-run]
   ```

4. When the push run on `MERGED` lands, attach it: `tools/releases.py attach-judgment RELEASE --config INSTANCE/deploy.json --runs PUSH_RUN_ID --checks VERDICT_CHECK_ID --audit m-…`. The pull request's run names `JUDGED`, not the release's commit, so it is never the one attached.

The deploy reads `JUDGED^{tree}` and `MERGED^{tree}` from the live checkout's git and takes the summary only when they are the same tree. Another tree is refused ("the release check ran on JUDGED, not MERGED, and its tree … is not MERGED's tree …"), and so is a commit whose tree git cannot read ("…, and the tree of … could not be read …"): what could not be read is never taken as the same tree. Only a full 40-character commit is asked of git; a summary naming anything else (`HEAD`, a branch, an abbreviated commit) is refused as a summary of another commit, as before. Everything else is judged as for a summary of `SHA`: its required steps, its unchanged checkout, a skip, and `--known-reds`, matched against that summary exactly as for any. A deploy that measures an `outcome` takes only a summary of exactly `SHA`, since it records the run at the summary's own commit.

`00-release-check.json` keeps `judged`: `{"judged_commit": JUDGED, "commit": MERGED, "tree": TREE}`, once the summary is taken as describing `MERGED`, whether it then passes, is taken with its known reds, or is refused for its failed steps or by its known reds. A summary refused as not describing `MERGED` records none, even when its tree is `MERGED`'s: one of a checkout that changed while it ran, or one made with `--only`. The release record keeps the same in `measurements.judged_tree`, with `"judgment": "pending"` until the push run is attached ([releases.md](releases.md#the-record)); its `release_check` counts are the judged run's, and their `commit` is `JUDGED`. A summary of exactly `SHA` reads no tree and records no `judged`.

### Known reds: `--known-reds FILE`

GitHub's aggregate classifier is a separate, stricter consumer of complete
evidence: see [CI expected browser failures](ci-known-reds.md). It uses policy
and validator code from the PR event's exact base SHA, verifies producer
run/attempt receipts and case identities, and preserves raw failures. Its
initial inventory has zero failure admissions; step-wide deploy acceptances do
not populate it.

A release ships with its own regressions fixed. A browser case that the live release's policy already admits, or that already fails on the live release, is not this release's regression, so it does not hold the release, but it is never counted as a pass either: it stays a failed case in the summary, in the release check's step evidence and in the record's counts, and the record names it as a known red, with what took it. `FILE` is an absolute path to a JSON object:

```json
{"live_commit": "FULL_SHA",
 "reds": [{"step": "native-colors", "case": "the exact case name", "live_summary": "/abs/live-check/summary.json", "why": "one line"}]}
```

A red the policy admits needs no live summary: its `live_summary` may be `null`.

Without the flag nothing changes. With it, a summary that did not pass is taken only when all of these hold; otherwise the deploy refuses at `00-release-check`, before it reads the live processes, stops or changes anything, with one line naming the first condition that fails ("known reds: …"):

1. The file is well formed: exactly those keys, `live_commit` a full commit, at least one red, each red a `native-*` step of this commit's release check, a case, an absolute `live_summary` or `null`, and a `why` of one line (at most 300 characters), no step and case listed twice.
2. `live_commit` is the live checkout's HEAD, as the deploy reads it (and still is when it reads the checkout again before the fast-forward).
3. Every step the summary should have run is in it, once. A summary that skipped steps (`--live`) or a small fix's scoped summary (`--scoped`) is held to the steps the deploy confirmed it should run: the steps it skipped, or the browser steps a scoped run did not run, are not missing there; a unit or the deploy's refusals that did not run always is, and for a scoped summary the wake replay too.
4. Every step that failed is a browser step. A failed `python-units`, `node-units`, `deploy-refusals` or `wake-replay` is never a known red.
5. Each failed browser step shows its harness ran to the end, read from the evidence beside the summary (`native/NAME/` and `native-NAME.log`). The Checks workflow's whole-run summary keeps no evidence of its own: it names the shards it was folded from in `combined_from` (`check-N/summary.json`), and a step's evidence is read in the one shard that ran it, in `check-N/` beside the summary's folder, as `gh run download RUN_ID -D DIR` keeps them (above, "A merged head its pull request's run judged"). That shard's summary must name the whole-run summary's commit and hold the step exactly as the whole-run summary has it; a shard that cannot be read, of another commit, or named otherwise than `check-N/summary.json` refuses, and so does a step no shard, or more than one, holds so. Then: it exited 1, its results file is readable and lists its cases, the summary's counts for the step are the ones its results file gives, the browser closed, and the harness reached its end. For the harnesses that write `native.json` with their fixture's exit, that exit is 0 and the log holds the harness's last assertion (`see native.json for exact failing assertions`), which it reaches only after the browser and fixture are closed. `tests/reader_native.mjs` serves its page itself, so it has no fixture; its log ends with the results it prints last. `tests/reader_compose_native.mjs` attests its end in `native.json` instead of its log: `fixtureExitCode` is 0 and `fixtureExitSignal` is null (both the fixture's own, held from its launch), `plannedPhases` and `completedPhases` are both exactly `run:chromium`, `run:webkit`, `runAnswering:chromium`, `runAnswering:webkit`, `runSending:chromium`, `runSending:webkit` (a phase is completed only once it returned and its browser closed), and `harnessCompleted` is true, which it sets only after every planned phase. An interrupted run still closes its browsers and writes `native.json`, so it is refused on these fields however many cases it holds. At least one case failed, and each failed case's name occurs once among the step's cases.
6. Every failed case of each failed step is listed for that step, by its exact name: no prefix, pattern or case folding, and a case with a suffix such as an engine is its own name.
7. Each needed red is taken by one of these, tried in this order:
   - The policy at the event base admits it: `.github/check-baseline.json` at `live_commit`, the live checkout's HEAD that the deploy fast-forwards from, read from the live checkout's git, admits this failure as GitHub's classifier (`tools/ci_known_reds.py`) would. The classifier reads the policy at the pull request's event base, never the candidate's copy, so the deploy never reads the policy at `SHA`: an admission the candidate adds or changes does not count for the candidate, and one it drops still stands until it is live. The policy must be one the classifier's own `load_policy()` takes, its sources read from the live checkout's git; one it would refuse refuses. The deploy runs `SHA`'s tools, so it reads the step list of the commit the policy reviewed, its `source_commit`, from that commit's own `tools/release_check.py` (run on a copy taken from the live checkout's git, in a Python of its own), and checks against it the policy's `required` steps, inventory, harness sources and admissions, and each transition's plan the same way; a step list that cannot be read refuses. The live commit's own steps are not the ones compared: a live commit that added a step and left the policy as it was keeps a policy the deploy takes. A policy malformed in itself (its schema, fields, duplicate identities, a step list other than its own `source_commit`'s, or a source hash that differs at its own `source_commit`) refuses. The deploy then compares the policy's steps with `SHA`'s release check: when `SHA` adds a required step, or no longer runs one, the policy did not review this check and admits nothing, and refuses nothing either, as when no plan matches below; a refusal when nothing else takes a red says the steps at `SHA` are not the ones it reviewed, and names them. (GitHub's classifier refuses such a run outright, since its summary's steps are not the policy's: it admits nothing there too, and has no live summary or owner's acceptance to fall to.) As the classifier does, the policy then picks the plan whose reviewed test sources are the ones at `SHA`, with `live_commit` as the approved base, so what `SHA` retires from the live commit must be the plan's reviewed `retired_sources` (`select_plan()`); when no plan matches, because a reviewed test changed, it admits nothing there, and refuses nothing either: each red then needs its live summary or an owner's acceptance, as at a commit that keeps no policy, and a refusal when neither takes it says the tests at `SHA` are not ones the policy reviewed. The case's identity (the name, phase, engine and expectedFailure from its row in the results file) must be an admission's, and so must the fingerprint of its failure: the row's error, its assertion and values with the summary's `checkout` taken out, and the test-source chain its stack names, read at `SHA`. The same case failing for another reason (another value, assertion, call site, or a stack with no test source) is "different assertion, values or source chain", as the classifier calls it, and is refused unless a live summary takes it. The runner profile is the one fact not compared: a local release check does not run on GitHub's runners. A live commit that keeps no policy admits nothing; a policy that cannot be read refuses.
   - Its `live_summary` is a release-check summary (full or `--only`, or the Checks workflow's whole-run summary, its evidence read from its shards as in 5) whose `commit` is `live_commit` and whose checkout did not change while it ran, in which the same step ran once, ended as in 5, and has that exact case among its failed cases. A composer run from before its harness wrote the end-of-run record (a `native.json` with none of `fixtureExitCode`, `fixtureExitSignal`, `plannedPhases`, `completedPhases` and `harnessCompleted`) counts when its `native.json` names the case failed and its browser closed; a run with any of those fields is read as in 5.
   - Its `live_summary` is an owner's acceptance file (below).

The summary must still describe `SHA`, run on exactly `SHA` or on a commit whose tree is `SHA`'s (above): one of another tree, of a checkout that changed, or made with `--only` is refused as before, flag or not. A listed red the candidate did not fail is not needed; the deploy says so and goes on. A listed red of a browser step a scoped summary did not run is neither failed nor passed: the deploy says it did not run (`known red not run: …`), lists it under `not_run`, never under the reds not needed, and goes on; the full run that follows on the deployed head runs it. With an outcome in the config its checks still read the summary as it is, failures included.

An owner's acceptance stands in for a live summary when the owner has taken a case on their word. It is a JSON object with exactly these keys:

```json
{"owner_acceptance": true, "cases": [{"step": "native-compose", "case": "the exact case name"}],
 "by": "APPROVING_ACTOR", "message": "m-…", "why": "…"}
```

It takes only a step and case it names exactly, in `cases` (each `{step, case}`), and only with a non-empty `by` and `message`; otherwise the deploy refuses. The record names the file as the red's `live_summary`, and the printed line says an owner's acceptance took it, by whom and in which message.

The accepted reds (step, case, live summary, its commit, why, and `taken_by`: `policy`, `live` or `owner_acceptance`) are written into `00-release-check.json` under `known_reds`, beside `passed: false` and the failed steps, with the reds not needed and, for a scoped summary, the reds of steps it did not run (`not_run`); the refusal is written there too. They go into the release record's `measurements.known_reds` ([releases.md](releases.md#the-record)). Every deploy, whatever it takes (a summary that passed, known reds, or a merged train), reads the policy at the live commit and puts the required steps `SHA`'s release check runs that it does not review into the record's `measurements.steps_beyond_policy`, printed on one line, so the next policy covers them; there is none when there are none or the live commit keeps no policy. A policy that cannot be read, or names no list of required steps, puts why into `measurements.steps_beyond_policy_unread` instead, on a line of its own, and does not stop the deploy. Each red there carries `said`, the line the deploy prints for it, and the deploy prints exactly those lines, one per accepted red, per red not needed and per red not run (`known_reds.SAID`, `known_reds.said()`): the words the operator reads are the ones the record keeps, and a red is never recorded without them. `--dry-run` shows the same: what it would accept in `00-release-check.json` and the record in `02-release.json`; it exits 0 when the reds are taken.

To make a live summary, run the release check of the live commit on a clean detached checkout of it, for just the steps you need:

```sh
git worktree add --detach ~/aim-worktrees/live-check LIVE_COMMIT
~/aim-worktrees/live-check/tools/release_check.py --only native-colors --out ~/aim-worktrees/evidence/live-LIVE12-colors
```

Its `summary.json` is the `live_summary`, and the evidence it names stays beside it, where the deploy reads it. Remove the worktree afterwards (`git worktree remove`); the evidence directory is outside it.

The config is a JSON object. Paths for profiles and routes are relative to `instance` unless absolute:

| key | meaning |
| --- | --- |
| `live` | absolute path of the live checkout the server and runner run from |
| `instance` | absolute instance directory, holding `data.sqlite3`, `run-server-NN/`, `run-runner-NN/` and any legacy `backups/` |
| `server_profile` | the server's profile; the backup, migration and CLI check use it too |
| `port` | the server's loopback port |
| `tailnet_origin` | optional; passed to the server as `--tailnet-origin` |
| `runner_profile`, `runner_id`, `routes` | the runner's profile, `--runner-id` and routes file |
| `python` | optional; absolute interpreter, default `/usr/bin/python3` |
| `outcome`, `reporter_profile` | optional, together: the outcome whose checks the deploy measures, and the profile of a member who is not its coordinator, who reads them, opens fix topics, writes the run and moves the release piece |
| `backup_root` | optional absolute directory for the instance’s pre-merge and pre-deploy backup bundles. A path under `/Volumes` requires the named volume to be mounted. Defaults to `instance/backups`. |
| `speed_seed_dir` | optional absolute path of an existing private directory for this instance on the SSD overflow volume. Enables retention and qualification of its routine release-speed seed. |
| `release_branch`, `repository` | optional; `release_branch` is the branch a verified new release fast-forwards on the live checkout's `origin` (such as `release/live73`); both keys are needed for `--train` and `tools/releases.py attach-judgment`: the branch trains merge into and GitHub's `owner/name` of the repository that branch, its runs and its checks are read from |

An unknown or missing key is refused. Keep the live config beside the instance it describes, not in the repository.

### Release speed checks

The release speed measures in Theseus Build use the usual outcome checks and
owner acceptance. Before stopping any process, deploy archives the live and
candidate Git trees and runs both on the same Chrome for Testing installation.
The installed deploy guard owns the harness and its fixture sources.
The pair keeps its disposable databases in the selected instance's owned test
temporary directory. The test lease protects an active pair from the sweep.
When the browser and fixtures close, the scratch databases are removed and
the logs and timing receipt stay with the evidence. If Finder writes
metadata while a release-speed or notebook fixture directory is being removed,
cleanup retries that directory once if the remaining entries are regular
`.DS_Store` or `._*` files. Cleanup leaves other residual entries in place and
reports any remaining error. If the pair is cut short while a fixture is still
writing, the sweep can remove it after the lease and open handles are gone.

The routine landing runner selects `--routine` for both sides. Each side
receives a database with at least 30,000 messages, 7,085
dossiers and 14,800 Notebook pages. The measured topics have 6,235 and 1,458
messages. The fixture adds 890 dossier stars and 2,752 Notebook stars through
Core.

The concurrent card comparison and Triage's Team baseline use the dedicated
agent board. Its Team has eight synthetic agents with post shares from 13%
to 74%. The two busiest have 50,000 and 25,000 commands and 6,000 and 3,000 hosted
turn receipts. Their work spans one to four topics each and includes pending
and acknowledged deliveries. Three agents write Notebook pages and cover
payloads, two publish attachments, and one builds two items in a recorded
release. Ten archived or kept-starred dossiers exercise the reader’s return
rules for agent discussion, cover changes, direct messages, answers and
unaddressed messages. Five of those dossiers carry stars of their own.

To repeat the Team-read baseline, run
`/usr/bin/python3 -I tools/release_speed_fixture.py CHECKOUT`
and keep stdin open. The tool prints the fixture origin and its per-agent
command and turn counts. Open `?team=w` on that origin as the fixture reader
or read `workspace_team` for workspace `w`. Closing stdin stops the server
and removes the fixture from owned test temp. A caller that needs a seed
after the command exits supplies `NEW_FIXTURE_DIR --seed-only` and removes
that directory after recording its results.

In the paired browser check, every view has 25 ms of added delay. A second
Reader open adds 80 ms to its editor-state read with the ordinary open as its
control.

The cold and switch openings use the served Clew bundle at `/clew/`.
The probe opens the large topic and selects the medium topic in Clew's
outline. At each opening it checks for a visible card at the first paint
mark and an editable reply box when the draft journal reports ready.
In `speed.json`, both `cold` and `switchedOpen` must name `page: "clew"`
and match the fixture's topic sizes. Subtract the read burst from first
paint for the 300 ms target. The 1,000 ms target measures time from the
first cold card to reply readiness, or zero if the box was ready earlier.
The other twelve checks keep their original page and controls, including
the separate Reader delay and saved-window comparisons.

Each measure has three samples per tree. Measurements keeps the first and
replay samples from both sides. The eleven relative checks pass when the
`aim_next`, `web`, `clew/public` and `tools` Git trees and their archived contents match
Live. For changed trees, a relative
timing can hold a candidate only if it exceeds the timing floor in both
pairs. Each side's replay uses the same tools and archived contents as the
first comparison. Read counts use their initial comparison. The timing
floor and owner acceptance are described in [What got worse](targets.md#what-got-worse).
The window and outcome checks added by item 678 use fixed limits. The
fixture opens the same topic cold with zero and three saved windows. It
records the first restored card and the point at which all three windows
and the topic's writing controls are ready. Each window timing measures the
page work after the latest opening or window read that finished by that
endpoint. The fixture restores two resident roots and one older root that
requires a history read. The trace retains restore start, each window read's
start and finish, and both endpoints from navigation start. It also records a
cold outcome's first visible topic card from navigation start alongside its
opening marks and reads. The timing limits use the 18-sample medians from three
same-code paired runs on Release 702 (`e393049e`) plus the largest of 15%, 5 ms
or the widest gap between those runs' medians. The fixture follows one committed
edit until the new words appear inside a window and counts the resulting views.
Each sample must stay at or below the baseline read count. The fixed limits
apply even when the paired live reading is slower or the trees match.
A timing over its limit triggers a confirmation run against that same
fixed limit, and the release stops when the median of the candidate's first and
confirmation samples together exceeds it.
Targets describe what the outcome wants to keep. The Reader and
authored-link ceilings subtract the requested improvement from the upper end
of Triage's Release 389 readings. The existing owner acceptance applies to one
check and candidate commit. Retrying the same commit beside the same live
release keeps its recorded hold until the owner accepts it. A fresh pair on
retry uses its own recording times. The duration check uses the times in the
original local release-check summary. The browser trace and tools are in deploy evidence
under `release-speed/`, referenced by `02-speed.json`. A refused or incomplete
browser run stops deployment before the live processes are stopped.

With `speed_seed_dir`, the gate takes the candidate seed before starting
Chrome. After a new release verifies and is recorded, deploy atomically
replaces that instance's retained seed. Temporary databases and unverified
seeds are discarded when the run exits normally. A forcibly terminated
deploy can leave a `speed-seed-*` staging directory. After confirming the
deploy has stopped, reclaim that staging directory from the private cache.
The retained seed names its exact checkout, archive digest and fixture
recipe. A missing or invalid cache uses a fresh seed.

For each recipe, the first reuse comparison measures both freshly seeded
boards, then compares those readings with independent copies of the retained
Live seed and the staged candidate seed. The release-speed timing floor applies
in both directions relative to the fresh sample set. The ordinary release
comparison still evaluates read counts. A verified ship records successful
qualification for the next landing. Subsequent landings copy only the Live
seed into fresh scratch with a new binding and seed the candidate afresh.
Qualification and retention run for new releases with a paired speed check
outside dry runs. Set the optional config key after installing and verifying
the guard that supports it.
Remove it before reverting to an older guard or to return to fresh pairs.

Land the speed rule through the installed predecessor guard. Install the
reviewed guard after the matching Core is live so the release check and
Measurements agree on the recorded decision.

Land this deploy change through the judged train path and install and verify the
updated deploy guard and its speed harness. After the live Core recognizes these
sources, the outcome coordinator
or owner defines the checks from
`/usr/bin/python3 -I tools/release_speed.py --definitions` (each array entry goes
in its own file for `aim-next check-define first-steps FILE`). Set the deploy
config's `outcome` to `first-steps` and `reporter_profile` to a non-coordinator
member of that outcome. Use the updated deploy tool for each subsequent release.
The deploy uses the same Chrome and Playwright settings as the release check
(`AIM_CHROME_FOR_TESTING`, `AIM_PLAYWRIGHT_CORE`), with Node on its PATH. A
merged train supplies the two Git heads. For Theseus Build, which verifies
deployment in its Checks stage, the deploy proceeds from that stage once the
gate clears. If another outcome has active checks that need a local
release-check summary, give deploy that summary instead.

`aim-next checks first-steps --readings` and the outcome's Measurements page
show the recorded readings by release. Cite the live and candidate readings in
the Record of each speed fix. To rehearse the measurement without a deploy, run
`tools/release_speed.py --repo REPO --base LIVE --candidate SHA --out DIR`.


#### Agent-card comparison

The agent-card slices reuse the topic probes from the release-speed check
while a second Chrome for Testing context keeps Team visible. Run the same
harness and eight-agent fixture recipe against both exact Git trees.

```sh
/usr/bin/python3 -I tools/agent_cards_speed.py --base BASE_SHA \
  --candidate CANDIDATE_SHA --fixture-revision EIGHT_AGENT_FIXTURE_SHA \
  --out EVIDENCE_DIR
```

Each side uses its own bound disposable fixture. The run applies 24 Core
commits in each of two one-minute windows and 55 in the next minute.
Writes are offered at regular intervals. Each write must start within one
interval of its scheduled offer and commit before that minute ends.
The three windows each include the same eleven topic measures, with a
commit during the probes. The concurrent run activates the starred jump
with Return and checks that the same resident dossier receives focus.
Fifty traffic commands are posts and supply the
median post time. Team read counts and server store time are reported by
view. A tree whose roster view serves the cards in the same response
reports the combined time for that view.

The evidence also keeps waits observed in Core's read lanes, the elapsed
SQLite write-lock acquisitions at BEGIN IMMEDIATE, and SQLite busy HTTP
answers. Write-lock elapsed time includes SQLite's own call overhead.
The harness leaves contention and request timings in the raw side reports.
The review ask for each card slice attaches its comparison.json alongside
the usual release-speed gate evidence. Use --quick to exercise the harness
on short windows and a small fixture.

### Measure speed margins on a new machine

Before the first landing speed gate on a new machine, run both production-size
speed harnesses against the same verified commit on that machine:

```sh
/usr/bin/python3 -I tools/machine_speed.py --repo CHECKOUT \
  --commit VERIFIED_FULL_SHA --out NEW_EVIDENCE_DIR
```

The command runs four pairs of each harness in sequence. Allow about an hour on
an otherwise idle machine, including fixture creation. `--rounds 1` runs one production-size pair of each
for a rehearsal. `--fixture-revision` pins the eight-agent seed to a different
full commit when comparing machines with a shared fixture recipe. The default
seed comes from `--commit`. The usual Chrome for Testing, playwright-core and
Node selection applies, with overrides `--chrome`, `--playwright` and `--node`.

`machine-speed.json` names the measured commit, fixture, browser and harnesses.
For every release measure it gives the count, range and median, plus the margin
to its current target at the median and high reading. The agent-card section
reports the same figures for successful Core store timings of the card data
views against the 20 ms line. It reports the Team roster separately and counts
successful, failed and unfinished requests for each view. Negative margins
show readings above the line. Each round keeps the original browser
traces and summaries beside the report. Use the report and exact receipts as
first-landing evidence. Both harnesses measure disposable fixtures.

## Dev Mac reboot setup

Stage the server and runner jobs as the instance operator, using an existing
deploy configuration and a private staging directory. For a bootstrap roster
that reuses repository seats, run [first start](first-use.md#first-start-from-a-roster)
to publish its rules, then stop the foreground supervisor before switching to
managed startup:

```sh
/usr/bin/python3 -I /absolute/live/tools/setup_instance.py \
  --config /absolute/instance/deploy.json stage-boot \
  --output /absolute/staged-launch-daemons
```

The two property lists name the instance operator as the service user and
retain the existing instance and authority pins. They start once per system
boot using the same startup probes, run records and logs as the login jobs.
Staging writes the files. Installation is a separate operator action. The
managed runner checks first-start readiness for a fresh roster with repository
seats. Its readiness record is bound to the instance and authority, so normal
membership changes can take effect after first start. Keep the rules page
published for managed runner startup.

For an installation, use the approved staged files in
`/Library/LaunchDaemons` with the ownership and mode required by the system
domain, `root:wheel` and `0644`. Unload the corresponding login jobs before
transitioning to system jobs. Verify both services before login and check the
bound `INSTANCE/login/health.json` report. Retain the accepted plists for
rollback. To disable automatic startup, unload the system jobs and remove
their installed plists. The existing run records identify the processes for
a deliberate service stop.

## Dev Mac login setup

After [preparing the instance](first-use.md#prepare-one-instance), use its
existing deploy configuration to install the login launchers and the owner
Signal sender. The server and runner profiles must bind the same instance.
Run the tool from the checkout that Dev deploys from.

```sh
/usr/bin/python3 -I /absolute/live/tools/setup_instance.py \
  --config /absolute/instance/deploy.json install \
  --signal-private /absolute/private/signal-settings.json \
  --seat /absolute/instance/coder.profile.json
```

The two LaunchAgents run once per login from the user's
`~/Library/LaunchAgents`. The installer writes the files for the next login.
The jobs read the current deploy configuration and pin the selected instance
and service actors. Reinstall after an authority change. The server uses the
deploy tool's listener settings. The runner uses its recorded source when
there is a source pin. Both services use the deploy tool's run records. The
login jobs use the current port after the previous bound server has stopped
and refuse startup while a conflicting bound server is running. The jobs
share the landing lock so startup waits for a deployment already in
progress. Launchd has no KeepAlive policy for either job, so it leaves an
intentional stop alone. Within its own run the runner supervisor retains
its usual recovery behavior. A saved pause still needs deliberate operator
resume.

After server readiness and runner acquisition, the runner job uses the
configured server profile for the bound Health read. Its latest successful
report is `INSTANCE/login/health.json`. The startup logs are
`INSTANCE/login/server.log` and `INSTANCE/login/runner.log`. A successful
login check does not create a release record.

Omit `--seat` to install no CLI wrappers. Repeat it for each explicit seat
profile. Wrappers are named `aim-next-ACTOR` in `~/.local/bin` unless
`--wrappers` names another directory. They use the fixed profile selected at
setup. An existing wrapper for a different instance stays in place.
Use `--launch-agents` to write a set of property lists to a staging directory.

## Signal sender settings on the Mac

The login installer copies its repository sender template into the private
instance login directory and writes `owner-signal.json`. Supply a private,
operator-owned JSON file with mode `0600` containing `signal_cli` (the
absolute executable path), `account` and `recipient` (international phone
numbers), and optionally `data_dir` (the absolute path of the already
configured Signal account state). Keep the phone numbers in that file. The
installer writes a private copy beside each version of the sender and leaves
the source file alone. A settings change installs a new sender path so an
invocation already authorized cannot switch recipients. The board origin comes from the deploy configuration's
`tailnet_origin`, or from an explicit `--signal-origin`.

The optional `owner-signal.json` sits beside the instance database. Keep the instance's `instance_id`,
the board's HTTPS `origin` and the existing Tony sender in `script`. To configure another person, add
their actor ID to `recipients`.

```json
{
  "instance_id": "local-instance",
  "origin": "https://board.example.ts.net",
  "script": "/absolute/path/to/tony-signal.sh",
  "recipients": {
    "person-id": {
      "script": "/absolute/path/to/person-signal.sh",
      "ask_text": false
    }
  }
}
```

For a separately configured recipient, the configuration stores the absolute
path to their sender script. The runner must own the file. It must be executable and unavailable for group or
other users to write. With `ask_text` off, the notice gives the author's name and reply link.
An explicit `tony` entry supplies Tony's settings. Otherwise, the runner uses the top-level script
with ask text enabled.

When the file contains `recipients`, the revision depends on each person's own entry, board origin
and script file. Editing another person's entry leaves Tony's queue and captured sends in place.
The existing configuration without `recipients` keeps its startup behavior. Adding the map for the
first time changes the revision of the legacy sender. A worker checks the current configuration,
batch recipient and readable source again before starting a captured send.
Every configured addressee gets their own notice when an Ask is committed. A
batch sends to one person. Restart the runner to pick up new or changed sender
settings.

An unread non-Ask from a person to another configured person queues a Signal mention, including a reply published by a choice. With `ask_text` on, the notice includes its first line.

## Trials: `tools/checks.py trial`

```sh
tools/checks.py trial --cli LIVE/bin/aim-next --profile P --outcome OUTCOME --of SHA --without 34 --revert SHA1[,SHA2] --out DIR
```

A trial asks whether leaving suspects out clears a stopped candidate (D34). It refuses unless SHA is the outcome's candidate with a worse reading not accepted, and every reverted commit lies between the live release and SHA. It clones the repository (`--repo`, this checkout by default) at SHA into a temporary directory, reverts the commits newest first (a conflict refuses), and runs that clone's release check with `--only` the steps the stopped checks read and `--base`. It reports the run with `check-report` as a trial of SHA, `without` the items and the reverted commits, and prints, by the same rule as the deploy, which stopped checks it cleared. The clone is removed whatever happens. The outcome page names the trial with the fewest items left out that clears every stopped check as the likely cause; a stopped check the trial did not read counts as still worse, and checks it did not rerun are not its results. It never posts: the coordinator says what it found in the fix topic.

## Release pipeline page: `tools/pipeline/build_pipeline.py`

```sh
LIVE/bin/aim-next --profile PROFILE --json releases > RECORDS
tools/pipeline/build_pipeline.py --releases RECORDS [OUTPUT]
```

writes the Release pipeline page from `tools/pipeline/items.json`, the edits each revision appends to the script, and the instance's release records (`--releases -` reads them from standard input). An item a release record names is shipped: it leaves its section, and SHIPPED lists each release, newest first, with its items and time; the "Changed" line names the newest. It fails when an item number is missing or listed twice, or when two release records name the same item. Item 84 replaces it with pipeline records in Theseus; until then, edit it here rather than in a temporary copy.

### Judged admission

`python3 tools/deploy.py admit SHA --config CONFIG` checks admission before a hosted judged run. The landing launcher calls `tools.deploy.admit(config, SHA)` before merge or combine. Direct-summary deployment checks again before its reporting and stop steps.

The [installed guard](../tools/gauntlet_admission.py) reads the protected GitHub Verdict when producer context is supplied for a multi-item judged bundle, an approved blocking waiter, or explicit Dev lookahead. Blocking waiters include ordinary and unclassified pieces. For a single judged item with no blocking waiter or lookahead, record the Verdict as it concluded, including red, and judge the source and rehearsal evidence.

A single judged item can pass ordinary work approved strictly after its
own frozen source. The guard checks that the candidate lands that source
and that the frozen files match its diff. Ties, earlier approvals, missing
approval times, unclassified work and open ordinary releases still block.
After Combine, the release must name the same source and carry its exact
freeze. The source version can advance when the piece leaves Wait.
Bundles and protected lookahead keep their existing rules. Neither freezing
nor verifying a protected lookahead can pass waiters by approval order.
Plain preflight records the passed waiters alongside all observed waiters,
including when another waiter blocks the candidate. The landing path lists
only the remaining blockers. If the pipeline revision changes between the
two reads, preflight refuses and keeps all newly observed blockers.

With producer evidence and at least one blocker, the guard can waive
the success requirement only on Dev. Every blocker must qualify by
approval order and the protected Verdict must explicitly conclude
`failure`. The guard still authenticates the producer attempt, Verdict,
PR associations and candidate tree. Before discarding the failed producer
context, it verifies that the frozen source was approved at or before the
producer's start. The result lists the work passed in `passed_waiters`.

Dev lookahead adds `--lookahead-artifact FILE` alongside `--producer-run`,
`--verdict-check` and `--pr`. The JSON file names the refreshed protected
artifact ID and its local ZIP path and digest. The judged train accepts the same
object in `lookahead`. See [Protected lookahead on Dev](landing-on-dev.md#protected-lookahead-on-dev).

The landing kit's `admission_preflight.py` command reports the proposed
range and current approval snapshot before full CI. It reads local Git
objects and the pipeline and exits 1 if current admission without completed
producer evidence would refuse. See [the landing invocation](landing-on-dev.md#check-admission-before-full-ci).

The config names `pipeline_outcome`, `pipeline_instance`, and one absolute `pipeline_broker` or `pipeline_profile`. A missing identity, unavailable or inconsistent pipeline read, approved piece without a freeze, or blocking waiter that the guard does not permit to pass refuses judged admission. Each check reads current records.

For an authenticated `--train` merge already on the release branch, deploy checks classification, ancestry and the one-item constraint. The waiting-piece check applies before merge and on direct-summary deployment.
