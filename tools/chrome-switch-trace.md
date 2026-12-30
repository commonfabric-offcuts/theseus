# Chrome switch trace

Use this diagnostic on a disposable local copy only. Ordinary builds ignore
`tools/chrome-switch-trace.patch`. Keep the original, uninstrumented run for
speed gates. The probe adds clock reads and a local User Timing mark when
enabled. Never deploy the diagnostic build or its generated archive.

## Capture

1. First compare the **unaltered** post-WAL Chrome `topic_opening` row with
   the matching earlier switch, including admission and Store sample counts.
   Keep topic, content, save state, device, viewport and visibility comparable.
2. In a separate checkout of the same source with the bundle dependencies
   available, apply the overlay and regenerate the local startup archive.

   ```sh
   git apply --check --whitespace=error-all tools/chrome-switch-trace.patch
   git apply tools/chrome-switch-trace.patch
   npm --prefix tools/web-bundle run build
   npm --prefix tools/web-bundle run check
   ```

3. Serve that copy on the local fixture. Use a fresh Chrome document. Switch
   between two ordinary, populated topics by clicking a rail row. Wait for
   the normal opening report to finish. Read the following in the same tab.

   ```js
   performance.getEntriesByName('theseus.switch', 'mark').map(entry => entry.detail)
   ```

   The mark is published after reporting. Its own startTime measures publication.
   Use the times inside detail for analysis. Each switch has a document-local
   number. Match the normal row by `started_ms` and its read timings. Discard
   ambiguous matches. No topic, actor, URL, draft or message content is added.
4. Repeat separately after typing, with a save in flight and with a queued
   second choice. Check that the winner owns its own click and queues. A
   superseded request without a successful opening produces no sample.
   Keep linked, cold, fallback, retry and background-tab cases separate.
   Discard the diagnostic checkout and its archive after use.

## Read one ordinary prepared switch

All probe clocks are document-relative milliseconds. Only the normal
`reads[].start_ms` and `end_ms` are offsets from `start`. Add `start` to
each before comparing them. The trace retains the three prerequisite view
names. Use the normal opening report for the complete read inventory.

- Require one each of `bootstrap`, `topic_opening` and `build` with a complete
  request attempt and completed read, no drops, retries or busy fallback,
  and `confirmed`, `joined`, `preparedSnapshot`, `snapshotFeed` and `admit`.
  A missing clock is unknown. Chrome supplies the click only while dispatching
  the captured event. Never substitute an earlier click.
- From `click` to the first read, inspect `openQueued` → `openResumed`,
  `target`, `beforeLeaveEnd`, `flushStart` → `flushLaunched` or `flushSettled`,
  `keepStart` → `keepEnd`, `departureReady`, `goQueued` → `goResumed` and
  `prepare`. A launched remote save may overlap the local keep. The two
  queues straddle the ordinary opening clock.
- Use the earliest prerequisite start and **latest** prerequisite end.
  Never add the three durations. Each request lists its attempts in order.
  `dispatch` is the fetch handoff after admission, before request options are
  built. `headers`, `jsonStart` and `decoded` bound the response work.
  `bodyEnd` stays null unless an existing unique resource tag supplies it.
  Untagged reads need a matched browser network trace to isolate body transfer.
- From the latest end to `burst`, inspect the build gate and snapshot
  confirmation, join, `script`, bootstrap acceptance, snapshot adoption and
  header installation. Some gates may have cleared earlier.
- From `burst` to `frame2`, inspect admission, merge, map, card creation,
  arrangement, menu, paint return, installation, arming and `frame1`.
  Deferred tools read and write batches can overlap the frame intervals.
  Use only events inside the interval. Pair repeated batches in order.
  `frame2` is the original first-card callback sample, a paint opportunity.
  A browser trace is needed for pixel visibility, style and layout attribution.

Subtract adjacent boundaries from click through first read, latest end,
script, burst, admission, arming, first frame and second frame. Their sum
must equal `frame2 - click` within clock precision. Check `script - start`,
`burst - start`, `frame2 - start` and `ready - start` against their original
reported values independently. Keep the existing gates and thresholds.
