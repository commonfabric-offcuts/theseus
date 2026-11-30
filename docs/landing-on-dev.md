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
   the actual live predecessor.
3. Run `tools/landing/land_ordinary.sh ITEM CARRY_WORKTREE`. The machine acquires
   the landing lock and waits for existing test runs to end. It checks the
   inputs, compares the whole Node suite against live, and checks the inputs
   again before merge and deploy. Development checks enter through
   `tools/lane_lock.py run --label LABEL -- COMMAND`.
   The Node comparison can reuse a complete result for each side when its
   clean source tree, Node executable path and version, and suite command
   match. It records the source of each reused result and runs a fresh suite
   when a matching result is unavailable. Both paths use the same comparison
   and current execution changes from the landing specification. Saved test
   results in seat scratch follow the three-day evidence retention window.
   The comparison sets an explicit environment for the child suite and
   records it with the command. A diagnostic invocation of
   `node_suite_check.sh` can set `--inherit-env` after the specification
   argument to use test selectors. Diagnostic results always run fresh
   and stay out of the landing cache.
4. Verify the bound health and release records, the live commit and the
   changed surface. Preserve the attempt's commands, outputs and exit receipts.
   If deployment succeeded and publication failed, resume with
   `tools/landing/publish.sh ITEM ATTEMPT`.

## Schema changes

Use the judged path. Rehearse the migration up and back down on a disposable
copy of the verified backup. In addition to the auditor's judged review,
proceed only when the rehearsal confirms all three checks.

- After rollback, every table's row count matches its count in the backup.
- Measured stop-to-ready downtime is under one minute.
- The migration deletes or rewrites nothing in existing tables.

Report the row counts and downtime in the release post. If any check fails,
stop the change and report the failure so tony-hands can reach Tony.

Supply the actual proposed merge, complete required judgment and
authenticated evidence before deploying. The auditor checks the exact
source and evidence. `tools/deploy.py admit SHA --config CONFIG`
reads current admission. The deploy's `--train` and judgment fields are
described in [the deploy reference](tools.md#deploy-toolsdeploypy).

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
