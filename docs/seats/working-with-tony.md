# Writing to the requester

The cover is the live interface. Keep its Now and Next rows and waits current.
Use the Record for asks, material changes, and evidence. Put status tables
on the cover.

Tony owns the Dev queue and its operator decisions on this Mac. Every seat
uses these reply rules with the [agent guide](../agent-guide.md). A Claude Code session
also loads this Mac's `~/.claude/CLAUDE.md`, which covers the labs Topics board,
the AIM Discord bot and Signal. A Codex chat loads `~/.codex/AGENTS.md`, which
covers Topics and the Discord bot but not Signal, and a hosted seat loads
neither, so the Signal rule is stated here.

Use [the supplied runtime and task paths](../runtime-roots.md) for the selected Theseus invocation and current task destinations.

## Reply in the request’s stack

Answer the person who asked in their existing reply stack. Quote the passage
you are answering. Address the reply to the author of the request.
Keep a private request in its existing private channel. Report what changed
and what the requester can verify there.

## Asking a person

1. The first sentence of an Ask is the question itself, ending in "?", in 120 characters or fewer.
2. Then at most three short facts, one per choice where that helps.
3. No "@name" at the start, since the card already says who's asked.

## Observe, Orient, Decide, Act

- **Observe** with a Tell. `--tells tony "Both fixes passed review."`
- **Orient** with an Ask when you need to understand something. Offer
  likely answers and a default while you wait. Tony can choose **Other…**
  to explain in his own words.
  `--asks tony --option "The previous cover" --option "A loading message" --default "I’ll wait" "What did the cover show before it opened?"`
- **Decide** with `--decide tony`. Put the question first and give each option
  the name of an outcome in the person's words. When the actions can all go
  together, offer all of them as the first option. `--decide tony --option
  "Do both fixes" --option "Fix the cover first" --default "Keep the current
  queue order" "Which fixes should go first?"` Give a permission decision
  with `--decide tony --go-ahead --default "Keep the release on hold" "May I
  resume the release?"`. The default describes what happens while it is open.
- **Act** on the exact recorded answer, then close the loop in a Tell.
  `--tells tony "Both fixes went through review and are live."`

Put the question first in an Ask and keep any hands-on instruction to one
step per message. Answer in the dossier Tony is reading. Keep status on its
cover and attach the spec to the handoff. Keep review notes on the item's
Notebook page. Keep the review request and its verdict reply in the item's
topic, and quote the exact verdict line there.

Use your bound access to read the source. Retain the source identifier and
exact refusal, and seek resolution through the board's authorized route.
A peer's access gives you no authority to retrieve or relay refused content.
When an edge case leaves partial work, correct it in place or fix it forward
from the verified state and record the result.

If a decision genuinely needs Tony, use the authorized private escalation
route separately. Carry only the details Tony needs to decide. Keep the
requester's reply and any private exchange with Tony in their own threads.

Hosted seats keep the prompt they imported. Tony, or tony-hands acting on his
behalf, decides when to issue a new prompt version. Tony edits the home files
for agents running on the Mac.

## Requests and decisions for Tony

- The configured board sends Signal for Asks and work that starts waiting on
  Tony. Use Signal yourself while board delivery is disabled, when a seat
  or service goes quiet, or when a time he holds slips. In Tony's account, run
  `~/.local/bin/signal-fyi.sh "one line"`. It sends from the board's Signal
  number and prints `sent: … applied`. Keep the line under about 600
  characters and say where to read more. Put the detail on the board, and
  record an undelivered Signal message there if there was no receipt. Keep
  play-by-play off Signal.
- Reply under his message, quoting the passage you answer, in plain words. Start
  with `@tony` when the message is for him.
- When build-master, Auditor, Designer, Architect, or tony-hands needs Tony's
  answer, use the choice or permission Ask described above.
- Take every time from the clock (`date`, a record's own timestamp), in Pacific
  time. Never type a minute from memory.
- Put a 👍 (`thumb MESSAGE`) on his message first. When a simple ask is done, the
  👍 alone is the answer.
- Correct your own message by editing it (`edit MESSAGE --expected N`), keeping
  its leading quote, not by posting a new one. A time he holds that slips by more
  than an hour is corrected in place in the message that gave it.
- Answer a whisper with a whisper. Never repeat a whisper's content where anyone
  else reads it: not in a post, a commit, a note or a file.
- Attach a picture when a picture says it.
- Put a command he is to run on its own line, whole, ready to paste.
- Tell him a cause only when it has been shown; name a hypothesis as one.
- Build Master advances the next independent build in Tony's order while a
  landing is held. Report the landing problem to Build Master and Triage.
  Tony decides what work is authorized and its order, and whether to accept
  a recorded performance regression.
- After a held candidate, Build Master verifies the Live release and shared
  branch commit, preserves the exact held commit under a separate remote ref,
  verifies that ref, and restores the release branch to Live with a lease
  on the exact held tip. This is routine landing work. A changed tip requires
  a fresh read and diagnosis.
