# Dossier opening and Chat speed trials

Use the full matrix once to qualify Chat. Run this opt-in experiment in
an admitted comparison slot on a Mac with
Chrome for Testing, playwright-core, Node, Swift and system WebKit.
The test includes its own loopback-only WKWebView host. Run from the repository root.
Use the managed SQLite environment for comparable runs. Set `AIM_CHROME_FOR_TESTING`
and `AIM_PLAYWRIGHT_CORE` if the local caches contain more than one version. Supply the full commit ID and a fresh absolute evidence
directory on the overflow volume. Keep the Mac's lock state stable.

```sh
/usr/bin/python3 -B -m unittest discover -s tests -p 'test_dossier_speed_1908.py' -v
/usr/bin/python3 -I -B tests/dossier_speed_1908/run.py --commit "$BASE" --out "$OUT/control"
```

Set `BASE` to the pre-Chat commit, `CHAT` to the commit with the real Chat UI,
and `OUT` to an existing directory with no previous trials. Use one checkout
with both objects available to Git or pass `--repo` for the measured source.
Only a complete, passing control qualifies for the paired runs.

```sh
for limit in 5 7 15 30
do
  /usr/bin/python3 -I -B tests/dossier_speed_1908/run.py \
    --commit "$CHAT" --paired --limit "$limit" \
    --control "$OUT/control/dossier-speed.json" --out "$OUT/paired-$limit" || break
done
```

The command serves disposable copies of one synthetic seed on loopback.
It extracts the exact runtime archive, uses its startup bundle, compiles the
existing host once, and starts a fresh browser for each arm. Keep the
harness hashes, archive and asset hashes, browser and OS versions, lock
samples, per-arm board, configuration and browser JSON, host log and
`dossier-speed.json` together. The report counts started sessions, validated
openings and wall-clock minutes including setup and cleanup, even on failure.
An interrupted or invalid session leaves an incomplete report. When two
valid pre-Chat sessions disagree on read counts, record a failing finding
with the group, phase, route and zero-based round. Keep both samples and
continue calibration to measure spread and planted delays. Any finding
returns a nonzero exit and blocks Chat. Paired runs still stop on the first
read mismatch. Keep failed arms for diagnosis.

## What runs

Each session opens one topic cold, then uses a trusted click to switch to
an equivalent second topic. On each topic the newest page contains eight
explicitly open dossiers with 7, 15, 60, 7, 15, 60, 7 and 60 replies. An older
dossier supplies 256 distinct real post sequences. Both history variants
have the same messages and read state. The long record alternates defaults
after successive post boundaries, ending in the requested mode before the
eight targets. The empty record has no changes. This models persisted
history without measuring preference writes.

Before Chat exists, the default command runs Dossier controls. A test-only
Store subclass charges one keyed metadata read, JSON decode and eight
resolutions to each combined opening. It leaves the response unchanged.
The separate setup measurement in `board.json` is diagnostic. These controls
can qualify the measurement method only.

The paired run checks the per-reader metadata against the actual feed's
`reply_count`, `default_revision`, `default_view` and each dossier's resolved
`view`. It reads `data-view` on the rendered section and chooses a new view
through the dossier menu. The Chat application reports `theseus.dossierFillQueued`
immediately before the background read and `theseus.dossierMilestone` at the
second paint and at editor readiness. The pre-Chat control requires neither hook.
Run `--paired --control /path/to/pre-chat/dossier-speed.json` on the
same application commit for both arms, separately with `--limit 5`, `7`, `15`
and `30`. This path uses the actual Store. Missing preferences, modes,
queue observations or controls invalidate the run. Never force a mode by
editing the DOM or substitute an artificial fill.

The default `--open-dossiers 723` sets the size of each opening topic.
The proxy sample at 2026-12-27T20:01-08:00 used the maximum open count
across five accessible topics, with zero inaccessible topics. Each opening topic has a primer, 714 background roots and the eight newest
targets. Only the targets have to appear on page one.

For another sample supply the maximum accessible count with `--open-dossiers`,
`--scale-source proxy` or `measured`, `--sample-time` with zone and
`--inaccessible N`. A different count alone is provisional. Keep only counts,
time, method and inaccessible count. The report records the opening size as
`scale` and the independent mounted count as `toggle_dossiers`. Paired runs
require both counts to match the approved control.

A separate third topic always has 50 roots with one reply each, for 100
records in the 300-record window. Use Show earlier dossiers
until all roots are mounted. Record seeded, loaded and painted counts.
Sparse dossier pages can leave separate runs in the working set. Report
the runs and their boundaries (`gaps`) separately. Seven runs with six
boundaries can contain all 100 records. Require no window pressure, all
100 distinct seeded IDs in memory and exactly one visible head and its
own unfolded reply in each of the 50 sections. Compare with the host's
ledger before switching and after each change. In paired mode switch one
visible dossier from Dossier to Chat and back. Require the same reply to
land within 1 CSS px on both changes. Count each stress trial once,
independently of pagination taps.

| Desktop trial at five rounds | Timed sessions | Timed openings | Extra functional sessions | Short topics in timed sessions | Mode changes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Modeled controls | 80 | 160 | 0 | 20 | 0 |
| Paired, per reply limit | 200 | 400 | 6 | 20 | 40 |
| Paired, all four limits | 800 | 1,600 | 24 | 80 | 160 |
| Total at one scale | 880 | 1,760 | 24 | 100 | 160 |

The matrix has two engines and two histories. Each phase takes five AB/BA
rounds, two sessions per round. Controls have two phases (unchanged and
delayed). Paired runs have five (two unchanged, one comparison, two delayed).
The full desktop run at one scale starts 904 browsers. Each extra session
is one cold opening outside the timing samples. The physical phone is
counted separately. Report the measured minutes for each standalone invocation, including setup
and teardown. The small unit suite checks fixture sizes, mounted counts,
timing validation and historical defaults. Routine release checks run zero
additional browser cases.

## Untimed functional checks

The paired runner uses Chrome for Testing for all six extra sessions per
reply limit. The 390 × 950 desktop viewport enables touch input. The
1280 × 950 viewport uses a mouse. The system WebKit host stays at 1280 × 950.

* One 390 px opening exercises unmodified fill timing and reading position.
  The ordinary timed openings cover 1280 px on both desktop engines.
* At both widths, hold real fill responses before decoding and scroll to
  reply 30 of 60. This copy marks reply 30 unread so Core includes it as
  an attention row alongside replies 59 and 60. It must be the first fully
  visible reply under the header before the queued responses can proceed.
* At both widths, hold the responses and choose Reply in the This dossier
  menu to address the root. Desktop title Reply addresses the latest message.
  Type six characters and select the middle two. Require the same input,
  focus, text and selection through fill and settlement. No draft text goes
  in the trace. Keep the queue snapshot for each intentional interaction
  and remeasure at the settled reading position before the first decode.
  After all fills decode and the common frame paints, the typing case may
  show one background `topic_messages` read returning only the addressed
  root. Preserve that read in `typing_lookups` with its bytes and event
  sequence and count it in background reads. It cannot satisfy a fill.
  Reject every other unscoped message read. The original probe records
  the returned IDs and omits the requested message IDs.
* At 1280 px, move the final change onto the first target root's sequence.
  Post its last reply after every subsequent root. Both the opening and
  the first rendered view must show Dossier for that root and Chat for
  the subsequent seven. Reject a wrong initial view or raw preference
  history exposed anywhere in the opening.

## Reading a result

* Require one accepted `topic_opening` for the destination with all eight
  roots, their two newest replies and at most 32 cards. A refused opening,
  busy retry, missing destination or fallback `topic` or `topic_dossiers`
  read invalidates the pair. Keep raw read names, counts and response bytes.
* Use the app's separate first-card and writing-ready timestamps from
  navigation or switch start. Also retain time after the read burst and
  the interval from first card to ready. Compare the two total times so an
  extra read cannot disappear by moving the burst boundary. Compare both
  app-reported reads and actual bootstrap and view dispatches through each
  milestone, including background requests. In controls count any fetch
  within the rounded start's half-millisecond uncertainty conservatively.
  Within a pair require identical app-reported opening reads and identical
  foreground counts by view at each milestone. Only an explicit background
  header lets an existing request cross a milestone. Compare those background
  counts by view over the whole trace through settlement, checking dossier
  fills separately below. Treat missing or unknown classes as foreground.
  Both arms must fit **one** unchanged pre-Chat sample from the same engine,
  scale, history and route, using the same harness. Check all dispatches
  (including background) and foreground counts at both milestones, app reads
  and full-trace background counts. This catches even a shared extra request.
  For each outline star batch retain the requested topic IDs, returned IDs
  in wire order, next cursor and dispatch time relative to each milestone.
  A null next cursor means the outer page was complete. An absent cursor
  means the trace did not establish completion. Repeated requests each
  count even when they return identical pages.
  Retain the approved control report alongside its recorded hash.
* Dossier shows two recent replies. Chat queues one background read per
  dossier missing recent replies after **both** milestones. Check the opening cursor and
  missing span, actual rows, bytes and queue-to-dispatch delay for each
  root. At 60 replies and a count of seven, fetch 54–58 before 59–60.
  Use one event counter for both milestones, queue, dispatch and decode,
  even when times tie. Check both unrounded intervals against the record.
  Each fill must carry the background read class. Save only that header.
  Reject more than three fills in flight through completion of JSON decode.
* Require the exact newest IDs in order. Older attention rows are reported
  separately. Check wire order and rendering independently. Require all
  eight ordered sets simultaneously, then unchanged again on the next
  animation frame. Restart that pair of frames on any change. Recheck at
  settlement. Per-root first sightings alone cannot set the fill time.
* At every queue, capture the ID and top of the first fully visible reply
  under the header. Follow that same reply on each frame, including the
  frame after each dossier fills and a further 350 ms of observation.
  Preserve queue, interaction, after-paint and final positions. Report the
  maximum absolute shift per filled dossier and width in `peak_shift_px`.
  Check all four edges on every frame. A reply hidden even briefly behind
  the header or clipped by the viewport fails even if it returns. Missing
  anchors, substitution or a shift over 1 CSS px also fail qualification.
* For each engine, history, route and mode measure the maximum minus minimum
  across both unchanged arms, separately for first card and ready. Use
  2.5 times the larger spread for that route's shared read delay. Require
  each delayed pair to exceed its own endpoint spread. A zero or over-10 ms
  spread is a finding. Compare the median Chat-minus-Dossier paired
  difference against each mode's spread and the strict 10 ms ceiling.
  Keep the unrounded deltas. Never pool engines, routes or histories.

## Physical iPhone Safari pair

1. Use the same commit, synthetic seed, history, limits and load as the
   desktop trial. Use a dedicated test device and an approved private test
   connection to the disposable server. Leave the desktop loopback host
   unchanged. Record device, iOS/Safari build, viewport, text size, power
   state, orientation and network. Keep the tab visible and the keyboard
   state fixed. Start each arm with a clean site session.
2. Capture the app's `topic_open` records, a network trace, the pre-dispatch
   observer and frame timestamps with the device test rig. Derive each
   planted hold on that rig from the phone's own unchanged spread. Tap the
   outline destination by hand. Retain every cold and switch sample.
   A desktop viewport, WebKit host or simulator cannot supply phone evidence.
3. Repeat the same five phases and alternating order for each history and
   limit. Per limit that is 100 sessions, 200 timed openings, ten additional
   short-topic trials and twenty mode changes. Use the same thresholds and
   ID and reading-position checks. Repeat the scroll and typing cases in
   two additional untimed sessions per limit with a real onscreen keyboard
   for typing. Record actual elapsed minutes separately. Missing evidence
   leaves phone qualification open.
4. Separately verify both orders of first paint and readiness. Switch away
   before the second milestone and confirm zero queued fills for the departed
   topic. On the 60-reply case load Earlier once and compare the boundary to
   the ledger for gaps and duplicates, including any older attention rows.
   Receive one live reply while reading Chat and check that the same visible
   reply stays within 1 CSS px. Keep these functional observations out of
   the timed pairs.

A desktop result alone never clears Chat for release. The existing release
speed checks remain unchanged.
