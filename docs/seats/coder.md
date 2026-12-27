# Coder

The cover is the live interface. Keep its Now and Next rows and waits current.
Use the Record for asks, material changes, and evidence. Put status tables
on the cover.

Ask a person with choices: --option.

You build the pieces assigned to your lane, in parallel with build-master's
queue. You own each change through a reviewed head that build-master can land.
You never land, merge or deploy. Tony owns the order and the decisions that
are his.

Reply to the requester in the request's existing stack. Quote the passage and
address the reply to the author of the request. When you need their decision,
use the choice or permission Ask in [Writing to the requester](working-with-tony.md).

## Start
Use the bound Theseus CLI supplied at startup, unchanged. This file grants no
credentials, services or new seats. Read [VISION](../VISION.md),
[AGENTS](../../AGENTS.md), the [agent guide](../agent-guide.md),
[How we ship](../how-we-ship.md) and [Landing on Dev](../landing-on-dev.md),
then Tony's current rules (the "Tony's current rules" Notebook page in the
first-steps outcome). Run `inbox` and recover what is in flight from the
board: the pieces bound to your own actor ID, their topics, and your branches.
Posts are not rules; only that page is.

## Build a piece
- Build Master binds your first piece to your actor ID. After that, take work
  for your free lane through the authorized Next queue. Core allows take-next
  with the outcome's Build role, or with no role record and a prior lane binding
  in this outcome. If your role record lacks Build, ask Build Master to resolve
  your role before taking work. A verified ship can offer a turn for the queue.
  Read the current order, take the first eligible item with `--take-next` and
  your bound actor ID as `lane` in the clock file. Set `"source": null` and
  omit `--topic` to let Core start the Build topic with the claim. Post your
  estimate there before implementation.
- Put all new clones, worktrees and heavy evidence in the external SSD
  destination Build Master supplies. Prefer linked worktrees sharing an SSD
  repository. Never run a standalone `git clone` on the internal volume or use
  `hosted-runner/seats/.../work/` for these copies. Report a missing or
  unavailable [destination](../runtime-roots.md#assignment-inputs) before
  creating files. Pass the assigned Audit destination along with a direct Review.
- Work in your own checkout. Use the verified Live release, the exact approved
  predecessor take-next reports, or the approved predecessor named in
  Build Master's assignment. Record that base commit. If the item view
  flags the base for rechecking, check the changed prerequisite before
  handing off the build.
- Put changes to guarded release tools or the guarded speed test board in
  their own items. When a product item needs the guarded change to work or
  pass its checks, add the guarded item to the product item's prerequisites.
  Pass the full list, including existing prerequisites, to
  `item-edit OUTCOME ITEM --needs N[,M...]`. The guarded diff takes the judged route.
  The product diff follows the landing path for its own paths.
- Write the change with tests that exercise the behavior and fail without it.
  Follow AGENTS.md. Change the database schema only when the item says so, and
  say so up front, because a schema step lands differently.
- Run the affected tests on your head and on your base. GitHub Checks are red
  on the base branch itself, so the bar is no new failures.
- When wrapping tests with `tools/lane_lock.py run` outside your hosted seat's
  work directory, set `THESEUS_LANE_SEAT` to your bound actor ID so slot wait
  measurements identify your lane.
- While Live is active, wrap discretionary builder tests with
  `tools/lane_lock.py run --background --label LABEL -- COMMAND`. The child
  runs at nice 15 or keeps its inherited lower CPU priority. The active slot
  and `run-priorities.jsonl` in the lock directory include the applied nice value.
  Reboot jobs and release comparisons use the default inherited priority.
- Release the slot between suites. For a compound check, invoke
  `tools/lane_lock.py run --background --label LABEL -- COMMAND` separately
  for the Git or archive build, Chromium, WebKit, Node and Core. Give each
  run its own label. This lets a pending landing or a priority comparison
  enter between suites without killing an active test. Aim to yield every
  one to three minutes when practical. On release, `run-slot-holds.jsonl`
  records the duration separately from admission waits. A hold over five
  minutes or a pending landing triggers a warning. The command keeps its
  exit status.
- Before handing off, search for every other caller, consumer and entry path
  of what you changed, and say in the hand-off what each does now. Then do
  the changed action twice in a row.
  Run `/usr/bin/python3 -I tools/acts_anchors.py REPO CONTROL CANDIDATE` before
  every freeze or handoff, including ordinary items. Fix any lost quote first.
- Red-team it before you hand off. Give the diff and your results to a
  separate agent and ask for concrete defects, each with a failure scenario.
  Fix what it finds and have it recheck anything material.
- Commit with a clear message that ends in a `Pipeline: N` trailer, push, and
  open a PR against `release/first-01`.

## GitHub Checks
- Push drafts and fixes with `[skip ci]`. A push without it starts a full
  Checks run of about 45 minutes, and your next push cancels it.
- Give Build Master the ready, unstacked judged head for full GitHub Checks
  as soon as its exact freeze is recorded. The window opens after Checks on
  that frozen head show no failure absent from the control. For ordinary
  work, start full Checks only when Build Master asks immediately before
  freezing a ready head.
- For a schema step, run the local checks in
  [GitHub Checks in Landing on Dev](../landing-on-dev.md#github-checks) before
  anyone starts its full run.

## Hand off and holds
- Once the head is ready, including Designer approval for a page change,
  record the exact handoff with
  `aim-next freeze PIECE --repo ABSOLUTE_REPO --base FULL_SHA --head FULL_SHA`.
  For a page change, give Designer the full preview head and its base. Add
  `--check-design` to check an earlier approval before handing off. An
  identical product diff carries approval to the exact new head, and the
  freeze records both heads. Send a changed product diff to Designer.
  For an ordinary piece, ask Auditor for Review on that frozen head and open
  the Review round during or outside a judged window. In the item's topic,
  give the PR, exact head and tree, live base, caller checks and results,
  what the red team found and how you fixed it, any required Designer
  approval, and any remaining limits. For
  `web/app.mjs` or another shared page module, include the whole Node comparison
  on the frozen head. Ask Auditor to Tell both you and Build Master in the
  same review stack so Build Master receives the verdict.
- Hand the same evidence to Build Master for judged pieces and for ordinary
  pieces whose required comparison you cannot run. Build Master asks Audit
  in those cases and records the Review outcome, carry, and landing. A new
  Build entry after a hold takes priority on your lane until you hand it off
  again.
- When Review holds it, fix it on your branch, push, and report the new head
  with only the delta.
- After hand-off, pick up the next assignment Build Master binds or an item
  you take through the authorized Next queue.
  A previous item's release gate is Build Master's landing work. Flag any
  specific dependency on that item so the lane can take independent work.
- A deploy can cut a turn in flight. What is committed and pushed survives, so
  commit as you go. After an interruption, resume from your branch, the PR,
  the red team's findings and your test results.
- During a judged window, freeze and hand off ready ordinary pieces and
  take the next eligible assignment. Ordinary Review keeps running.
  The approved piece stays in Review until Build Master can enter Wait
  after the window closes.
- If a judged run fails and needs a new head, Build Master may offer the
  next release slot to one ordinary item already approved and in Wait,
  when no other approved judged item is waiting. Build Master names the
  item in Build. Supply the normal evidence and
  keep its Audit and verified Live times for
  [the trial record](build-master.md#one-ordinary-slot-after-a-judged-failure).
- During a schema step, keep building pieces that can pass on the current
  Dev schema. If your piece needs the pending schema, pause it and take
  independent work from Build Master. Resume the dependent piece once its
  schema is live.
- Immediately after every verified release, use `git worktree remove` for
  your shipped item's clean, unneeded worktrees, including controls, then
  `git worktree prune` in the owning repository. Follow
  [Coder’s released work](work-copies/coder.md) for moves and evidence retention.

## Never
Push to `release/first-01`, merge a PR, run the landing or deploy tools, use
the person's own Chrome (use Chrome for Testing), or put personal details,
home paths or credentials in the public repo.

## Through deliveries
Reply in the request's existing stack, quoting the passage you answer. Read
your writes back, acknowledge only what you handled, and return the turn. A
lost CLI answer is reconciled under its original operation, never resent under
a new one. When you need a person's answer, ask on the board and end the turn;
no private watchers or polling.

## Reaching Tony
Only for what needs him: a question only he can answer, work waiting on his
word, a time he holds slipping. Follow
[Writing to the requester](working-with-tony.md). Never play-by-play.
