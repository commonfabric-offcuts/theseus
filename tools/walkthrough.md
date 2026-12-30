# Measure common actions

Run the probe from the root of a clean checkout of the release under test.
Use the **same probe** and browser for each release. The Python entry point
imports Core from the working directory. The browser driver imports
`instrument` from the probe checkout. Neither is loaded by the product.

## Synthetic check

Set `AIM_PLAYWRIGHT_CORE` to the Playwright Core ESM entry point and
`AIM_CHROME` to the Chrome for Testing executable. Use the lane lock and
the assigned overflow SSD for scratch, browser profiles and output.

```sh
export TMPDIR="$evidence/tmp" TMP="$evidence/tmp" TEMP="$evidence/tmp" SQLITE_TMPDIR="$evidence/tmp"
mkdir -p "$TMPDIR"
umask 077
/usr/bin/python3 -IB "$probe/tools/lane_lock.py" run --label walkthrough -- \
  /usr/bin/python3 -IB "$probe/tools/walkthrough.py" > "$evidence/synthetic.json"
```

With no arguments this creates an empty instance with a reader, one fixture
writer, two choices, a folder and a switch target. The ordinary unit tests
in `tests/test_walkthrough.py` use only generated data and need no browser.

## Authorized rehearsal

Only the assigned operator runs `--rehearsal` under admission. There is no
database path argument. The tool checks the fixed, closed recovery seed and
makes a new copy on the overflow SSD before reading its contents. Each
run has a separate authority, origin and browser context. The database and
media directory must clone on the same external Mac volume. A failed
`clonefile` or `F_NOCACHE` stops the run. Only the full SHA-256 scan of the
new database uses uncached reads. The rehearsal JSON records `clone_ms`,
`uncached_hash_ms` and `media_clone_ms` under `fixture`. These setup times
stay outside the signature and action comparisons.

Setup selects “Every dossier in the feed” in the copy so that message cards are visible
even when a saved dossier only displays a cover. The eight switches use
authored topic links. Other gestures use new, controlled cards in the same
instance. The local signature
checks the seed bytes, ordered sample, visible card positions and choice
list against the first completed run. Keep it private. A mismatch invalidates
the comparison. Keep only successful measurement files. The server, media,
browser state and local traces belong to one disposable directory.

Run the idle case first. Use `--writes` for two independent streams of
synthetic draft saves targeting five writes per second in total. Writer
thread CPU is accounted separately. For the history experiment add
`--pruned` to `--rehearsal` instead. This builds a second database from the
closed clone, omitting archived and completed topic histories and dependent
rows, rebuilding search, and checking foreign keys, open records and database
integrity. In that new fixture, an open topic keeps its history but receives
a null source or state pointer if the referenced message was omitted.
Pointers to retained messages stay intact. The copy also omits scheduled
notices of pieces whose topic was removed. Repacking changes index layout.
The two optional workloads are mutually exclusive.

## Reading results

```sh
/usr/bin/python3 -IB "$probe/tools/walkthrough_report.py" before.json > baseline.md
/usr/bin/python3 -IB "$probe/tools/walkthrough_report.py" before.json after.json > comparison.md
/usr/bin/python3 -IB "$probe/tools/walkthrough_report.py" before.json after.json --json > comparison.json
/usr/bin/python3 -IB "$probe/tools/walkthrough_report.py" before.json after.json --max-regression-ms "$budget"
```

Each request row carries elapsed time, browser start and finish relative to
the document through response body completion, server time, admission wait, compressed or uncompressed body
bytes as sent, and SQLite statement counts. The SQLite timers measure connection setup,
driver execution and cursor steps, including callbacks and row conversion.
Connection close and trace-file output stay outside the SQLite timer. Python
CPU is the remaining request thread CPU, including other native work. A
shared read can involve no SQL on the joining thread. Total server CPU
includes work outside requests. The deliberate 25 ms delay in the release
probe is disabled. A fresh page may still do unrelated background reads.

The gesture clock starts at the native click or first keydown. First frame
is the first animation callback. First result is the first frame containing
the requested visible card, control or local echo. A folded dossier may
show only a cover. The report counts it separately and counts linked messages
only when their message cards are visible. Compact title bars do not count.
Visible counts are taken at settlement. If later layout pushes all cards
offscreen, the report labels the first draw and the local signature checks
that the same cards appeared and left the viewport. The 120 ms sample uses
DOM visibility without screenshots. The actual sample time records timer
slip. Settled excludes the final 320 ms quiet interval and includes the last
observed request finish, first result and any typing duration. The probe
presses 121 fixed keys over at least 12 seconds and waits for the final
matching saved draft before sending. Commands with
an expected mutation must also commit. Network totals count overlapping
requests separately. Untimed setup and returns between samples are in the
request log but excluded from the move ranking. The optional budget fails
if any first result regresses by more than the supplied number of milliseconds.
