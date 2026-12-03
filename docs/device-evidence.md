# Device evidence: Safari's engine and the phone check

Chrome for Testing runs every page check. Two more sources of evidence cover what
Chrome cannot show:

- **Safari's engine.** The release check runs the same page checks again in
  Playwright's WebKit build.
- **A real phone.** The phone check page records what an actual phone did and
  posts it to a topic.

## Page checks in Safari's engine

`tests/webkit_native.mjs` runs the Chrome checks against the same isolated
fixture, with WebKit's own mouse, touch tap, keyboard, text input, screenshots,
colour scheme and viewport. Each mode runs every check its module offers. The
only exceptions are the checks it skips by name, each with a reason, and a skip
whose check no longer exists fails the run.

| Release step | Module | What it covers in Safari's engine |
| --- | --- | --- |
| `native-webkit-colors` | `tests/reader_colors_native.mjs` | Reading colours in light and dark: own and agent cards at rest, on hover and with keyboard focus; the hovered passage against a native selection; quoting a selection; colours at phone width with touch |
| `native-webkit-whispers` | `tests/whisper_native.mjs` | Every whisper check, including the phone-width layout and the dashed line in both schemes |
| `native-webkit-notebook` | `tests/notebook_pages_native.mjs` | Every Notebook page check, including 390 wide in light and dark, and the harness's own wait across a navigation (below, "A read across a navigation") |
| `native-webkit-rail` | `tests/outcome_rail_native.mjs` | The rail at 1280 and 390 wide, Tab order, lit outcomes, the outline and the "☰ Outcomes" drawer at 390 wide, moves in place, the right rail as a sheet and a panel, and each pencil's title line in every state at 320, 375, 390 and 1280 wide, light and dark, its start held before the server has it with Playwright's own request routing, as Chrome's request-stage interception holds it |
| `native-webkit-pipeline` | `tests/pipeline_native.mjs` | Every pipeline page check, including the page and an item's record at 1280 and 390 wide |
| `native-webkit-device` | `tests/device_native.mjs` | The phone check page itself, below |
| `native-webkit-new-line` | `tests/new_line_native.mjs` | The red New line staying while read on screen, at 1280 and 390 wide, on a topic and a conversation, until a message at or above it is opened (by a card, the Reader's arrows, or a link); a lost read answer; no card reported read that the marks line or a conversation's Show row pushes off screen, and none held back by the rail's drawer. Its checks hold a read or lose an answer with Playwright's own request routing |
| `native-webkit-invite` | `tests/team_invite_native.mjs` | Every check of inviting an agent from an outcome's Team panel: the line, the chips, Return, the prompt and its copy glyph, a refused copy, a taken name, a refusal once the person no longer organises the outcome, Inviting… and a lost answer, a sign-in file not written with Try again, the same name typed again after a reload or a lost answer, and each state at 320, 375 and 390 wide by touch and on a laptop, in light and dark. Its checks hold or lose an answer with Playwright's own request routing, as the Chrome harness's interception does. The pages run with touch from the start, since WebKit cannot take touch away from an open page: the laptop width is measured in a touch window |
| `native-webkit-targets` | `tests/targets_native.mjs` | Archiving, completing and bringing back an outcome: Complete · Archive and each Bring back at 320, 375 and 390 wide and on a laptop, in light and dark; the full round by touch and by keys, with the Outcomes home following live; a member who does not own the outcome offered nothing; a send into an archived outcome refused with its writing kept. It skips the target, kind and checks cases that hold a press across a commit, since they wait on the Chrome harness's network log, and the two that read what those wrote |
| `native-webkit-reading` | `tests/topic_reading_native.mjs` | The topic page's acts at 1280 wide with a pointer and 390 wide with touch: 👍 on the bar, the card and in the Reader, ✅ and 🚫 on a go-ahead ask, ↑ ↓, Return and Reply on the bar, a phone's two taps, a cut-off card scrolling in place, the guide, read cards, quiet agent talk, the reply arrow, reply stacks, #img, ⌥↑ and ⌥↓, and the time beside the saving sign. A finger drag has no counterpart in this harness, so on the phone the cut-off card is held to scroll and to stay under 60% of the window, and the drag itself runs in Chrome (`native-reading`). Safari tells a page nothing of the clipboard, so here the image button is held to read Add image; Paste image is pressed in Chrome. WebKit's test context keeps no Blob in IndexedDB, so an image #img picks is held to be added with its row saying its bytes were not saved on this device, and the Reader part runs in a page of its own. What ⌘Z gives after ⌥↑ or an #img pick is recorded as an observation, not held: here it takes back the typing before it as well, so ⌘Z is held in Chrome |
| `native-webkit-health` | `tests/health_native.mjs` | Every Health page check but two, among them a scoped release's line (item 608) at 320, 375 and 390 wide with touch and on a laptop, light and dark. The check that puts the Health page in a tab behind is skipped, since each page here is a window of its own and stays visible, and so is the check after it, which clears the failing wakes that one lights |

Five rail checks are skipped. Each depends on a Chrome harness tool that this
harness does not have:

- three hold a read open with request interception;
- one reads Chrome's network event stream;
- one records response bodies.

Each skip and its reason is recorded in `native.json`, under `skipped`.

`native.json` also lists the run's qualifications: where WebKit differs from
Chrome, and how the harness handled it.

- **Tab.** Plain Tab in Safari reaches only form fields. The harness presses
  Option-Tab, which is Safari's key for moving to every item.
- **Touch.** A WebKit context has touch, and with it no hover, from the moment
  it starts. A check that turns touch on gets its page loaded again in a touch
  context, at the same address, size and colour scheme.
- **Selection colour.** WebKit paints a page's `::selection` colour
  translucently. The selection band is found in the colour WebKit actually
  painted, and that colour must be a mix of the stylesheet's colour.
- **Selection height.** WebKit paints a selection over the glyph box on its
  first line, and from the line top to the glyph bottom on later lines. Chrome
  paints the whole line box. In Safari's engine the black hover is therefore
  required to cover the selection, not to match it exactly. On the first line
  it is up to 4 px taller than the selection, above and below.
- **Paint timing.** WebKit paints a new selection one frame after the event
  that made it. Each screenshot waits two animation frames.
- **Phone width.** A WebKit "phone" is a desktop window at phone width with
  touch, not iOS Safari. Its device scale stays at 1.
- **Leaving a page.** WebKit reports each read a page still had out when it
  navigates away as a page error ("... due to access control checks"), though
  the page handles the failure; Chrome reports none. Such an error, arriving
  between the main frame's navigation request and its arrival, is recorded as
  an event of the leaving page, not an error (`tests/webkit_native.mjs`).
- **A read across a navigation.** A read a check has out when its page
  navigates (to a Notebook page, say) has no page left to answer it, and
  Playwright ends it with "Execution context was destroyed". The harness's
  wait, `until()`, takes that as "not yet": it waits for the page it went to
  to have its document (its DOMContentLoaded), within the wait's own bound,
  and then reads again. Any other error still ends the wait at once, and so
  does a page closing while the wait is out for the page a read went to: the
  wait reads once more and meets the closed page's own error. The Notebook
  mode holds this on a real page with four checks of its own,
  `notebook harness until …`: a read whose page navigates while it is out;
  a read the page refuses and a read of a closed page (each read once); a
  condition that never holds and a page gone to a document that never loads
  (each timing out at its own bound and no later: no read begins after it,
  and the wait ends within a second of it, or of its last read's answer; the
  second with no read again); and a page that closes while the wait is out
  for the page a read went to.

Running these modes in WebKit found two faults, and both are fixed:

- **Topic strip.** Safari stores `scrollLeft` in whole pixels, so a lit topic
  beside the open one could stay cut by under a pixel. The strip is now always
  placed on a whole pixel, rounded towards the row it is showing
  (`web/outcome-scope.mjs`). On a phone the strip has since given way to the
  drawer (`web/rail-drawer.mjs`, "☰ Outcomes" on a topic or a Conversation),
  which lists the topics top to bottom; the rail mode checks there that the open topic and a lit neighbour
  show whole.
- **Pipeline Turn on.** A live change could arrive while Turn on was still
  reading the pipeline. Focus then never reached the pipeline's title. Now a
  read overtaken by a newer one finishes when the newer one has painted
  (`web/pipeline.mjs`).

To run one mode yourself:

```sh
tools/native.py --out "$(mktemp -d)/webkit" webkit-device
```

playwright-core comes from `--playwright`, else `AIM_PLAYWRIGHT_CORE`, else the
one version under `~/Library/Caches/deno/npm/registry.npmjs.org/playwright-core/`.
Playwright finds its own WebKit build.

## The phone check

Some things only a real phone can show:

- the picker a phone offers for a names list;
- holding to select text, and the selection handles;
- the keyboard taking space from the page;
- a system notification;
- the tailnet page itself.

The phone check is a page of the app. Open it on the phone at
`/?phone-check=<topic id>`, over the tailnet address. It shows one step at a
time. Each step asks for one thing and writes down what the phone did, and every
step except the last has **Skip this step**. The person types nothing about the
results. Where only their eyes can tell (a notification appeared, the colours
read easily), they answer with one tap.

The last step shows the record as plain lines. **Send to Theseus** posts it to
the topic as one message from the person: a line per step, followed by the full
record as JSON. The page then reads the message back from Theseus and says
whether it matches exactly. If a send is lost, tapping again repeats the same
operation, so the message is recorded once.

What each part records:

| Step | What the person does | Evidence recorded (JSON key) |
| --- | --- | --- |
| Start | Taps **Start** | `page`: address (`origin`), whether it is `https` and on the tailnet (`.ts.net`), the `actor` and `instance` the page signed in as, the pointer type of the tap (`startPointer`: touch, pen or mouse), `userAgent`, `screen`, device pixel ratio (`dpr`), `viewport`, the visual viewport (`visual`), `touchPoints`, whether the pointer is coarse (`coarse`), whether hover is unavailable (`hoverNone`), colour `scheme`, and whether it was opened from the Home Screen (`standalone`) |
| The names list | Picks the requested fixture name from the list the phone offers for the reply-address box (the same `datalist` box the app uses) | `names`: the value picked against the one asked for, the input type of each change (`insertReplacementText` when picked from the list, otherwise how it was typed), the box's font size, and the page zoom before and after (a phone that zooms into a small box shows it here) |
| Holding to select | Holds on a word until it is selected, drags the handles to cover the words asked for, then taps **That is my selection** | `longPress`: the selected text against the words asked for, the longest hold in ms, the pointer types, how many times a long press opened the context menu, and how many times the selection changed |
| The keyboard | Taps the writing box, types, selects a word with the handles, then taps **Record the keyboard** | `keyboard`: window and visible heights before the keyboard and at its smallest, whether a resize was seen, whether the box and its Send button stayed in view, the zoom, the length typed, and the selection's start, end and text |
| A notification | Taps **Allow and show a notification**, then answers **It appeared** or **Nothing appeared** | `notification`: whether the browser offers web notifications at all (`api`), the permission before and after the request, whether the test notification was shown or the error raised, whether it was tapped (`clicked`), and the answer (`saw`). It uses the same code (`web/attention.mjs`) as the topic page |
| Reading colours | Answers **Both read easily** or **Not easily** for an own card and an agent's card drawn with the app's own classes | `colours`: the scheme, each card's computed background and text colour, their contrast ratio, and the answer (`clear`) |
| Send | Taps **Send to Theseus** | One message in the topic. The page shows its id and whether the copy read back from Theseus matches exactly |

`native-webkit-device` runs this page in WebKit and checks that:

- every step records what really happened;
- a value that is not a name finishes nothing;
- a typed name is recorded as typed, not as picked;
- nothing is sent before the last tap;
- a lost send is retried as the same operation;
- the message holds exactly the record the page showed, and is recorded once;
- at 390 wide every control is at least 44 px tall (except the app's own names
  box, whose height is recorded), and nothing scrolls sideways.

Headless WebKit has no phone keyboard, no picker, no long press and no system
notification. There, the record says so (no resize seen, typed, mouse), and
that is exactly what a phone's record is compared against.

A preview serves the page on a copy of the live data. The evidence then lands in
that copy's topic, and taking the preview down deletes it, so read the message
before then.

## Virtual passkey ceremonies

The native passkey suite uses a disposable HTTPS loopback origin and Chrome
for Testing's virtual authenticator. It runs the regular passkey pages,
people listener, Core transactions and the pinned verifier. The loopback
origin is admitted by the fixture alone. Its certificate is trusted only in
the disposable browser contexts.

Set `AIM_TEST_PASSKEY_PYTHON` to the Python executable inside the pinned helper
environment. Set `AIM_PLAYWRIGHT_CORE` to the playwright-core package
directory and `AIM_CHROME_FOR_TESTING` to the Chrome for Testing executable.
Run the suite with the shared test lanes:

```sh
python3 tools/lane_lock.py run --label "virtual passkeys" -- node tests/people_passkeys_358_native.mjs
```

The suite observes enrolment, the explicit Continue gesture, message return,
sign-out and renewal across a listener restart. It also holds real verifier
answers until the competing transaction has committed, to check one-use
setup links, revocation during verification, and nonzero sign counters.
Physical Safari passkey evidence is recorded separately.
