# Hosted unit jobs (item 665)

Python remains one required release step, run by multiple hosted jobs. A job
runs whole test files. The planner deals files longest first into the least
loaded shard, using measured file wall times in `.github/check-weights.json`;
new files take the median until the next refresh. This keeps added files in the
plan and avoids one alphabetical directory accumulating the expensive tests.
Node units and deploy-refusals each have their own job. Browser and replay
selection retain their existing rules.

Item1071 changes Python's job cap to
`max(30, ceil((dealt file minutes + setup minutes) * 2))`, including empty
partitions. Setup is counted once. The generated `timeout_minutes` reaches
Checks unchanged. Node/deploy-refusals keep their1.5 factor, browser jobs
keep the workflow's100-minute override and replay keeps45 minutes. These are
budget defaults. The planner and its two exact planning data paths are ordinary paths under the train and Core guards. The judge and deploy paths stay guarded.

The planner and runner share an import-free inventory matching unittest's
filesystem rules: valid `test_*.py` modules under `tests/`, descending only
through packages with `__init__.py`. Package initializers are also planned
files, since discovery can load tests or a `load_tests` hook from them.
Non-package subdirectories and invalid module filenames are excluded. The
runner assigns each discovered suite to the file or initializer that produced
it, including failed imports, module skips and custom test identities. Hooks
still control their suites as in ordinary unittest discovery; planned files
suppressed by a hook contribute no tests. No unplanned synthetic filename is
added to a shard's receipt. Package files use the same measured median as any
new file, and their partition receipts combine with exact coverage checks.

A planned partition may discover zero tests: an empty initializer, an empty
module or a file suppressed by a package hook still belongs in the inventory.
It completes with unittest's `Ran 0 tests` / `OK`, its exact file receipt and
timings. Only partitioned Python accepts that result; an unpartitioned empty
run still refuses. Combining requires every planned receipt, disjoint exact
file coverage, successful partitions and a positive total test count. An empty
partition is completed work; an absent partition remains missing, and an
entirely empty suite cannot pass.

Each Python process writes its partition (index, total and files), count, wall
time, file times and 25 slowest tests. Its unittest names and result lines stay
compatible with the release evidence readers. The combined summary holds one
`python-units` result: counts sum across disjoint files, and passing requires
every planned partition. It also names every planned job and every missing job
or required step, including a job cancelled before publishing a summary.
Missing work never becomes a passed result or a quarantine success. The deploy
continues to read the ordinary required steps and refuses incomplete Python.

The runner uses the measured median weight for new files. Refresh the weights in `.github/check-weights.json` from `timing.files`. Python retains the per-process bytecode cache from `run_step` for both its own checks and nested child checks.

The second instrumented Python receipt ran 3,017 tests. It caught the matching
tool-record exclusion missing from that closed list (corrected), plus the
unchanged start-line racing-open case using real time to open a line and a
fixed November 17 cut time. That race was reproduced on the release-90 source
and now supplies the fixture's `T0` to both writers, retaining its concurrency
assertions without a calendar deadline. No start-line product code changed.
