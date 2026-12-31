# Testing the two feeds on synthetic messages

These tools are for an isolated checkout. They create a disposable board and never accept a database or a server URL as input. Keep the numeric samples, worktrees, scratch parent and results on the scratch volume. Use a new directory for each source checkout. No service, package installation or sign-in is needed for the fixture.

## Start a board

Run this from the harness checkout. Set SEAT to your own lane, SCRATCH to an existing private directory and SHAPES to the folder of approved numeric samples. CHECKOUT is the absolute path of the clean source tree to serve. Omit --checkout to serve the harness checkout itself.

```sh
THESEUS_LANE_SEAT="$SEAT" /usr/bin/python3 -I tools/lane_lock.py run --background --label clew-fixture -- /usr/bin/python3 -IB tools/clew_fixture.py --scratch "$SCRATCH" --shapes "$SHAPES" --checkout "$CHECKOUT"
```

The one-line answer names the private loopback origin, instance, loaded build, topic sizes and shape digest. Open /?topic=trail there. On a checkout that also supplies the experimental entry, use /clew/?topic=trail on the same origin. Type harbor, orchard or trail on stdin for a real commit from another writer. Type stop or close stdin to shut down and remove the board. Use --paired to enable the fresh command, which starts another private copy from the unserved synthetic seed. It has a new session. Never forward this local listener to the network. Port 61616 is reserved for a separate, supervised phone trial.

Omitting --shapes selects tiny placeholders. With the three supplied files the sizes are as follows.

| Key | Input file | Construction |
| --- | --- | --- |
| harbor | largest.json | Use a partial cycle of 430 oldest rows followed by 12 complete cycles of 900. Parents stay within each cycle. --sample-only keeps one complete cycle. |
| orchard | long-tables.json | 48 rows plus the separately counted 116,623-character table outlier. |
| trail | ordinary.json | 125 rows plus 17 invented drawings on 13 rows, seven delayed by one second. |

Only the numeric descriptions and fixed categories enter the generator. The texts, identities, option words, media, stars, covers and fold state are artificial. A missing parent outside the sample starts a new dossier. Markdown balances length and line count before inline decoration. The samples represent Build traffic and cannot establish the speed of every outcome.

## Drive the browser

Use Node 22 and the system Python. For Chromium set AIM_PLAYWRIGHT_CORE to the Playwright Core directory and AIM_CHROME_FOR_TESTING to the Chrome for Testing executable. For Safari use a Mac whose owner has already enabled Safari automation. The runner starts its own safaridriver and closes its session. It never changes Safari preferences. The working window stays in front.

```sh
THESEUS_LANE_SEAT="$SEAT" /usr/bin/python3 -I tools/lane_lock.py run --background --label clew-smoke -- node tools/clew_pairs.mjs --checkout "$CHECKOUT" --scratch "$SCRATCH" --shapes "$SHAPES" --engine chromium --mode smoke --sample-only --topic trail
```

Use the same command with --engine safari for a real Safari check. Omit --topic for all three. Smoke exercises all seven lines and accepts the older opening record. It never returns a speed verdict. Wait for the machine's admission limit before launching. The raw samples and any interruption are in cases.ndjson in the printed results directory.

| Mode | Required changes to the smoke command | Result |
| --- | --- | --- |
| stress | Remove --sample-only and --topic. Use Chromium once. | Keeps 5,700 distinct messages in an additional TopicViews model in the tab while driving the ordinary capped page. The number of mounted cards is reported separately. No score. |
| dry | Remove --sample-only and --topic. Use a released checkout with opening visibility records. | 15 alternating pairs of today's page against itself on each topic. |
| compare | Remove --sample-only and --topic. Add --baseline /absolute/path/to/dry/cases.ndjson. | Recompute the spread from raw calibration rows. A is today's page and B is Clew on the same checkout. |

For the two timed modes run alone on the quiet Mac, Chromium first and real Safari last. One-minute load must be under 2.5 before and after every case. Run each engine's calibration and comparison with the same current-page stamp, harness, machine, samples, browser version and viewport. Calibrate again after a change to the current-page stamp or the runner, including a change confined to the Clew probe. Use --selectors FILE only if the new page needs different CSS selectors for card, box, rail or fold, or a different same-origin path. The rail links must identify topics with data-topic-id, cards use data-id and folded rows use aria-expanded. Keep the reply input a text control. Each page needs a stamped app.mjs entry and the same Symbol.for('theseus.topicWorkingSet') inspection function returning fullRecords. The probe samples this count on first display, DOM changes, scroll frames and completion. It requires both presses to target the same fold button. It confirms two typing inputs before sending the live reply and keeps typing until the reply arrives. Each arm starts a new browser session on a fresh private board. Invalid runs stop and retain the offending sample. Do not substitute a new arm for a slow sample.

## Read a result

The runner passes the page type to the probe. When installing the probe directly, pass `side: 'clew'` for Clew. For today's page the probe waits for the row immediately above the expanded button, excluding the load-more placeholder. For Clew it waits for a newly visible message below the same button. A star or open question can split the hidden rows. After an already visible card, only a message that was hidden in that run before the press counts as revealed history. The button and message cards must be siblings. A previously laid-out card, a change to the button label or an arrival after the next visible message cannot confirm expansion. Before scoring a Clew refold, the probe waits until every message revealed in that run is hidden or removed. It tracks message IDs across moves and replacements, including rows outside the viewport. Run `node tests/clew_fold_2177.mjs` under the background lane with Chrome for Testing and Playwright WebKit installed to check both layouts without a server.

The disposable HTTP server counts served script and CSS responses from navigation start, recording their paths, stamps and encoded and decoded lengths. It excludes queries and headers. A 300 ms quiet interval closes the cold sample, then another check after all actions catches late imports even if the browser's Resource Timing buffer fills. The fixture's assets command returns this log for the current case only. The runner rejects today's page without startup-app.mjs or a Clew page that loads it. The probe adds speedtest:opening-read-answered, speedtest:first-message-shown and speedtest:reply-box-ready from outside the product. The first mark follows decoding the opening response. Two animation callbacks bound the first visible frame and input and update frame estimates. For a live response while reading older messages the new card must be laid out, even if it is below the viewport. The probe follows the old visible card, the typing box or the fold control for 1.25 seconds.

Every case reports the signed gap in milliseconds between the answer mark and the recorded opening read end. A positive gap means the probe started later. The record rounds its absolute start to the nearest millisecond. The summary flags any change in the 300 ms classification and reports each topic's minimum, median and maximum gap. The two on-time counts are reported separately. If the two clocks classify even one opening differently, the runner writes a held report, exits nonzero and refuses that calibration for comparison. Each opening must have one corresponding read and a distinct recorded ID. Calibration and comparison also check a digest of the computer name.

The score checks an acknowledged topic_open with initial visibility, zero hidden time, the opening read and card timestamps. It compares the median of 30 keys in each fold state, each live update and fold direction separately, readiness from pointer press, and the count of intervals above 33 ms in five seconds. A comparison loses a metric only with at least 12 positive differences and a median paired increase above the dry median absolute difference. Any candidate anchor movement or loss fails the corresponding topic. At least 13 of 15 candidate openings must take at most 300 ms on each topic. Bytes are informational. Chromium is diagnostic. Only Safari returns a desktop pass or fail. Typing on the actual phone and the one-second readiness check on the real board are separate.


## Rehearse phone typing on loopback

The local check uses a new synthetic instance, an expiring one-time link, and a separate controller tab. It never binds the phone relay or changes either application. To run the automated check in a mobile Chromium viewport, use the same environment as the desktop smoke test.

```sh
THESEUS_LANE_SEAT="$SEAT" /usr/bin/python3 -I tools/lane_lock.py run --background --label clew-phone-check -- node tests/clew_phone_2177.mjs "$SCRATCH"
```

For a manual local rehearsal, use the fixture command above with tools/clew_phone.py in place of tools/clew_fixture.py. The default compares two attempts on the current page. Use --compare only once the other page has a reply box. A single line prints the PID, expiry, unique cookie name and path to a mode 600 file containing the link. Keep that file private. Press Return on the owning terminal to stop. Closing stdin, SIGTERM and the ten-minute expiry also shut down the instance and remove the file.

Open the link in a fresh private browsing session. Open the test tab and tap the reply box. Type the alphabet twice by hand. Use only made-up letters because the test app may save drafts. Leave the draft unsent. After a moment, return to the first tab, check the result, close the test tab and repeat once. Close all the private tabs when done. Each round uses the first 30 trusted insertions, measured from beforeinput to the second animation callback in the visible test tab. The controller collects times and never reads the typed words. Medians stay on the device. They are separate from desktop keydown timings.

The disposable listener accepts direct loopback requests only. It refuses a Live session cookie and sets a unique Secure, HttpOnly, SameSite=Strict cookie without enrolling a passkey. Keep the relay closed until the feed, a separate reviewed phone listener, a quiet window and a private handoff with Tony Hands are ready. Never forward the desktop listener. The local check cannot establish timing or tab behavior on the actual phone.

## Supervised phone trial

Keep the desktop harness on its reviewed commit. This phone-only tool runs from
a separate checkout. Use the combined feed as CHECKOUT. Test with disposable
loopback ports first. The command below requires independent review and a quiet
window agreed with Build Master and Tony Hands. The reserved port becomes
reachable as soon as the command starts listening.

```sh
THESEUS_LANE_SEAT="$SEAT" /usr/bin/python3 -I tools/lane_lock.py run --background --label clew-private-phone -- /usr/bin/python3 -IB tools/clew_private_phone.py --checkout "$CHECKOUT" --scratch "$SCRATCH" --shapes "$SHAPES" --phone-window "$AGREED_HTTPS_ORIGIN"
```

Use the private HTTPS address with port 5194 supplied by Tony Hands. The
existing private forward ends on loopback port 61616. The tool starts a new
synthetic board and accepts only its random trial cookie. It uses the people
listener's normal origin, session and bearer checks with a disposable reader.
No passkey setup, sign-in or sending is available. The device never enrolls a
credential. No desktop server handles requests.

Give Tony Hands the reviewed tool and feed commits, PID, stop command
(`kill -TERM PID`), cookie name, expiry and path of the private file. Keep the
link itself off the board. Use a fresh private Safari session. In each test
tab type the alphabet twice in the reply box, leave it unsent, then return to
the timing tab. Allow two minutes. The two medians stay in the timing tab.
Stop with Return, EOF or SIGTERM. The tool also stops automatically after ten
minutes. Verify the port closed and the private file disappeared.
