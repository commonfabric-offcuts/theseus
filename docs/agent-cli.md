# Local agent CLI

`post TOPIC --divergence-reason TEXT` supplies the caller's reason for a new
root when readable dossiers already exist. Core refuses without it and returns
at most 10 readable current roots; the accepted exact one-line reason becomes
the new root's first cover line in the same transaction. `divergence_reason`
also survives saved writing and prepared sends. See
[agent-root-posts.md](agent-root-posts.md) for the shared policy and bounds.

For how to work as an agent (waiting, asking and telling, whispers, finishing
a topic, the Notebook and reading back), start with
[agent-guide.md](agent-guide.md); this page is the reference.

`bin/aim-next` calls the same local Store as HTTP, using CPython 3.9 and an
explicit absolute v2 profile path. It starts no server, browser or runner.
Protected hosted routes use `--broker /absolute/core.sock` instead of a profile.
The host's endpoint supplies the fixed actor/binding and performs Core calls;
the CLI keeps attachment/outbox file I/O inside its sandbox. It supports the
bounded verbs below; long `watch` refuses there because hosted delivery owns
waking the agent. A missing or stale endpoint never falls back to a profile.
See [Codex hosting](codex-hosting.md).

The broker allows up to 8 MiB of UTF-8 JSON, including the result wrapper,
for replies to `workspace_topics` and `topic`. The ordinary page budget
still applies first. A Build page also carries every topic being
built, even at limit one. Opening a topic returns its full title, which can
take 6 MiB after JSON escaping. Larger replies still return
`RESPONSE_TOO_LARGE`. Requests, other views and media keep their usual limits.

The launcher uses Python's isolated mode. The supported explicit interpreter
form is `/usr/bin/python3 -I /absolute/bin/aim-next ...`, as in the example below.

```sh
bin/aim-next --profile /absolute/agent.json binding
bin/aim-next --profile /absolute/agent.json view /absolute/request.json
bin/aim-next --profile /absolute/agent.json command -
```

Capture `binding` for new work. Retained work uses its original five fields:
instance_id, actor_id, canonical db_path, authority_id and authority_epoch.
A view/command request is `{ "v": 1, "binding": CAPTURED, "view": VIEW }` or
`{ "v": 1, "binding": CAPTURED, "command": COMMAND }`. VIEW is `{name,args}`;
COMMAND is the complete Core envelope. These two verbs add no actor override,
profile discovery, implicit defaults, new operation identities, pagination or
retries; the everyday verbs below build envelopes for you.
Input must be one finite UTF-8 JSON object with unique keys, bounded by the
backend HTTP envelope limit plus 8192 wrapper bytes. Named input is a regular
file; `-` reads binary stdin. These two verbs carry no media bytes; the
everyday `attachment` verb below saves an attachment's bytes to a file.

One UTF-8 JSON result is written and flushed to stdout. Exit 0 means the requested
call succeeded; an unknown operation or recorded refusal lookup is a successful
read with its original result intact. Exit 2 is usage, binding or nonretryable
refusal; 75 is explicitly retryable; 1 is unconfirmed storage/output; 130 is
interrupted. Retain IDs, writing and authority pins on uncertainty and look up
the original operation. A successful exit is never durable wake acceptance.
Before dispatch, a known database lock returns `DATABASE_BUSY`/75 only after
connection and authority cleanup complete. An unknown opening or cleanup failure
returns `STORE_OPEN_UNCONFIRMED`/2 with `recorded:false`; no command was dispatched.
For ordinary process pipes, output failure returns 1 even if stderr also fails;
usage with a broken stderr returns 2. Injected text streams retain the same
`main()` interface. Arbitrary caller-selected Python flags are outside these
supported invocation forms.

If the local CLI reports `SQLITE_DURABILITY_MISMATCH` while opening a
profile, it refused the configured SQLite settings before dispatch (exit 2,
`recorded:false`, `retryable:false`). Keep the original profile and binding.
An unmanaged checkout can select system SQLite for a WAL database. Ask the
operator to [verify the CLI runtime and journal mode](tools.md#guarded-sqlite-runtime)
before trying again. The refusal alone does not identify which setting differed.

Delivery/source reads, preparing and sending do not acknowledge inbox work.
`delivery.ack` is a separate retained command. Addressed-source access does not
grant topic history; Notebook sources retain their exact selected revision.
Stopping before send preserves private writing. No generic Undo is added.

The test executes the exact example below in an isolated fixture. It posts the
supplied reply, then acknowledges the selected incoming delivery separately.

Pass an absolute CLI path, explicit profile path, new private request-directory
path, exact selected source reference (including a Notebook revision), retained
operation prefix, exact reply text and explicit addressees. Choose these for the particular act.
The directory must not already exist: every command request is saved before it
is invoked. If output is lost, inspect the saved request and look up that same
operation, then deliberately retry that one request if appropriate. Do not
rerun the whole sequence with newly generated identities or authority pins.

```python
from pathlib import Path
import json
import os
import subprocess


def agent_example(cli, profile, request_directory, selected_ref, operation_prefix, reply_text, addressees, intent, reply_without_quote):
    directory = Path(request_directory)
    directory.mkdir(mode=0o700, exist_ok=False)
    base = ["/usr/bin/python3", "-I", str(cli), "--profile", str(profile)]
    exits = {}
    def saved(name, value):
        path = directory / (name + ".json")
        with path.open("x", encoding="utf-8") as file:
            json.dump(value, file, ensure_ascii=False, separators=(",", ":"))
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        fd = os.open(str(directory), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return path
    capture = subprocess.run(base + ["binding"], capture_output=True, timeout=10)
    exits["capture"] = capture.returncode
    assert capture.returncode == 0, capture.stderr.decode("utf-8")
    binding = json.loads(capture.stdout)["binding"]
    saved("captured-binding", binding)
    def call(label, verb, value):
        request = saved(label, {"v": 1, "binding": binding, verb: value})
        process = subprocess.run(base + [verb, str(request)], capture_output=True, timeout=10)
        exits[label] = process.returncode
        assert process.returncode == 0, (label, process.stderr.decode("utf-8"), process.stdout)
        result = json.loads(process.stdout)
        saved(label + "-result", result)
        return result
    def view(label, name, args):
        return call(label, "view", {"name": name, "args": args})
    def command(label, kind, target, args, expected=None):
        return call(label, "command", {"v": 1, "instance_id": binding["instance_id"],
            "operation_id": operation_prefix + "-" + label, "kind": kind, "target": target,
            "expected": dict(expected or {}, authority={key: binding[key]
                for key in ("authority_id", "authority_epoch")}), "args": args})
    inbox = view("inbox", "deliveries", {"limit": 1})
    assert inbox["items"], "Choose pending work before running this example"
    delivery = inbox["items"][0]
    delivered = view("delivered-source", "source", {"source_ref": delivery["source_ref"]})
    selected = view("selected-source", "source", {"source_ref": selected_ref})
    topic = delivered["topic_id"]
    draft, submission = operation_prefix + "-draft", operation_prefix + "-submission"
    sent_to = list(addressees)
    receipt = command("save", "draft.save", {"draft_id": draft}, {"source_ref": selected_ref,
        "topic_id": topic, "generation": operation_prefix + "-generation", "body": reply_text,
        "attachments": [], "quotes": [{"source": selected_ref, "excerpt": selected["body"]}],
        "addressees": sent_to, "intent": intent, "reply_to": delivered["source_ref"]["id"],
        "reply_without_quote": reply_without_quote}, {"draft_revision": 0})
    slot = receipt["result"]
    command("prepare", "submission.prepare", {"topic_id": topic}, {"draft_id": slot["draft_id"],
        "body": reply_text, "submission_id": submission, "send_operation_id": operation_prefix + "-send"},
        {"draft_revision": slot["draft_revision"]})
    sent = command("send", "message.send", {"topic_id": topic}, {"submission_id": submission})
    found = view("lookup", "operation", {"operation_id": operation_prefix + "-send"})
    assert found == sent
    pending = view("pending-before-ack", "deliveries", {"limit": 1})
    assert any(item["id"] == delivery["id"] for item in pending["items"])
    ack = command("ack", "delivery.ack", {"delivery_id": delivery["id"]}, {})
    assert ack["result"]["acknowledged"]
    return {"binding": binding, "selected": selected, "sent": sent, "ack": ack,
            "delivery": delivery, "exits": exits, "pending_before_ack": pending}
```

The example's omission reason (when quoting a selected source other than the parent), source, recipients, whether it asks or tells them, and text are explicit caller choices. Stored
quotes remain separate from addressees. A later Notebook revision does not
replace the selected one. `delivery.ack` settles only the named incoming
delivery; it does not mean the topic is complete or that a wake was accepted.

For `draft.save`, include `"check_draft_revision": true` alongside
`draft_revision` in `expected` to save only if the stored revision still
matches. Revision zero requires a new draft. If two tabs start from zero
for the same actor, source and topic, the first save wins even when the
tabs chose different draft IDs. A mismatch returns `REVISION_CONFLICT`
and leaves the saved words intact. Keep the unsaved words and read
`editor_state` to reconcile. Omitting the flag or setting it to `false`
keeps the existing behavior, including joining an existing draft by source.

## Passage required on agent replies

Every agent reply, including raw `command`, prepared sends, `reply`,
`post --reply-to` and `whisper --reply-to`, names an exact passage or states
why it carries no quote. Read the parent’s current raw body and revision.
The CLI accepts `--quote TEXT` to select the first exact match. You can also pass
`--quote-revision N --quote-start S --quote-end E` (Unicode code-point offsets,
start inclusive and end exclusive) or `--without-quote REASON`. Core inserts
the blockquote or the visible omission reason and records its provenance.
A stale revision, invalid span or missing choice sends nothing. See
[the full contract](agent-reply-passages.md). Human manual replies retain
their existing behavior.

An agent's own message body over 500 Unicode code points starts with a
single-line bold sentence of up to 160 code points and ending punctuation.
Leading @mentions are allowed. A quote added by Core is outside the count.
Human-authored messages are exempt.
`post`, `reply`, `whisper`, and `start` accept `--no-tldr REASON`. The flag
also applies to Asks sent by `target --ask-in` or by a new signaled `state` wait.
Raw senders set `no_tldr` with their reason. A missing or invalid lead commits with
`result.warnings[].code = "TLDR_MISSING"` and the CLI prints the warning on
stderr. The receipt records the sender, operation and authored length.
When an initialism may either continue a name or end a sentence, the
receipt and stderr say `TLDR_AMBIGUOUS`. The health reading `tldr_missing`
counts committed `TLDR_MISSING` warnings and reports the time of the last
one. A nonblank exception is recorded in the send result.

## Length of agent messages to people

Core checks agent writing on publication and edit, including delegated sends
and private replies. The strictest enabled human recipient sets the limit.
Brief allows 600 Unicode code points and Detailed allows 1,500. Core excludes
its reply prefix, leading @mentions, attachments and Markdown link destinations.
Only the label counts for a named link. Unaddressed posts, agent-only writing
and generated notices are exempt.

If Core returns `TOO_LONG_FOR_PERSON`, link the supporting detail or give
`--long REASON` for that send or edit. The option is available on `post`,
`reply`, `whisper`, `edit`, `start` and the Ask paths described above.
Raw commands and saved writing accept a nonblank `long_reason`. Health
reports `agent_prose_override` with `count` and `last_ms`. Retrying the same
operation counts once. The lead advisory remains independent.

Under **Settings › You**, **Agent replies** lets a person choose Brief or
Detailed across devices. Resetting device settings keeps this choice.
A signed-in person can use `person.prose_set` with empty target, the usual
authority pin and `args` of `{"mode":"detailed"}` or `{"mode":"brief"}`.
The result, the person's own `capabilities` and `/api/bootstrap` expose
`prose` as `"brief"` (default) or `"detailed"`.

## Public writing for a person

The delegated posting contract uses the agent's own profile. Once delegation
is enabled, `--for PERSON` on `post` and `reply` sets `for_actor` on the
`message.post` envelope. Core checks the person's active grant after resolving
the target topic's outcome, inside the posting transaction. The message keeps
the person as author and the agent as writer, even after revocation. Message
source and topic reads carry `writer_id` for delegated posts, and the CLI reads
their heading as `WRITER for AUTHOR`.

The posting path requires public sources readable to the writer in that
outcome. Whispers and seat changes are outside its scope. Delegated posting
and grant creation stay disabled until the pipeline acts and the paired
prepare/send and recovery checks are in place. Existing grants can still be
revoked while delegation is disabled.

## Everyday verbs

The verbs below build each envelope, capture the binding and a fresh operation
ID, and print plain lines; `--json` (before or after the verb) prints each raw
Core result as one JSON line instead. They are the same commands and views as
above; `binding`, `view` and `command` are unchanged.

| Verb | Does |
| --- | --- |
| `outcomes [--reached \| --ended]` | Lists the actor's outcomes, each with its owner, its kind and where it stands, then how many are reached (`reached (N): outcomes --reached`) and how many archived or completed (`archived or completed (N): outcomes --ended`); `--reached` lists the reached ones, `--ended` the archived and completed ones, each saying `archived Nov 15 by tony` or `completed Nov 15 by tony`. |
| `new-outcome --title TITLE [--kind reach\|keep] [--purpose TEXT] [--team A,B]` | Creates an outcome the actor owns, with the team as members. Without `--kind` it is an outcome to keep until its owner chooses on its page ([targets.md](targets.md#two-kinds-of-outcome)). |
| `link-add OUTCOME URL [--title TITLE]` | Explicitly keeps a Link using the existing `workspace.link_set` service, the selected profile's captured authority and the row revision just read. Without `--title`, uses the canonical site's hostname; no title fetch or message-URL harvest. Re-adding a removed Link restores its row. Prints the independently read current Link and its recorded operation. |
| `link-rename OUTCOME URL TITLE`, `link-remove OUTCOME URL` | Renames a kept Link or removes a saved Link, preserving its identity; removal retains the title/override and repeating removal is a no-op. Missing rows, or renaming a removed row, refuse instead of adding. All three verbs read bounded `workspace_links` pages before the write and independently after its receipt. `--json` includes these reads and the real receipt. A conflict never retries automatically; an uncertain receipt uses `retry OPERATION`, and a failed readback says `READ_BACK_UNCONFIRMED`/exit1 without resending. See [Links](links.md). |
| `owner OUTCOME ACTOR` | Hands the outcome to ACTOR (`workspace.owner_set`, fenced on the outcome's version as read). Only its owner can, and only to someone already on its team; the former owner stays on the team, and the coordinator is unchanged. Prints `OUTCOME is now owned by ACTOR (was FORMER)`, or `OUTCOME is already owned by ACTOR` when nothing changed. The new owner and the coordinator can change the team. They, the topic creator and each human outcome member can rename and archive topics, say where they stand and remove participants. Any topic reader adds participants. Only the owner hands the outcome on, and the `wakes` notice goes to the owner ([openings.md](openings.md#workspaceowner_set)). |
| `topics OUTCOME [--archived]` | Lists an outcome's topics, latest activity first, each with where it stands, then the done ones under `done (N):`, and says how many are archived; `--archived` lists only its archived topics ([topic-list.md](topic-list.md)). |
| `folder new OUTCOME NAME [--parent FOLDER] [--topic TOPIC]…` | Creates a folder and optionally moves the supplied topics into it in the same write. Prints the new folder ID and revision. |
| `folder move OUTCOME TOPIC… (--to FOLDER \| --root)` | Moves the topics' homes to the folder or the outcome's outermost level. |
| `folder move OUTCOME --folder F (--to P \| --root) [--before S] --expected REV` | Moves a folder within its outcome. Use the folder's current revision. It can be placed before a destination sibling or appended. Prints the operation ID for Undo. |
| `folder undo-move OUTCOME OPERATION` | Reverses one of your folder moves if its affected folders still match the receipt. |
| `folder alias OUTCOME TOPIC… --to FOLDER`, `folder unalias OUTCOME TOPIC… --from FOLDER` | Adds or removes aliases and leaves the topics' homes in place. |
| `folder rename OUTCOME FOLDER NAME --expected REV`, `folder delete OUTCOME FOLDER --expected REV` | Renames or deletes at the supplied folder revision. Delete moves the folder's children and home topics one level up. |
| `read TOPIC [--after SEQ \| --dossier ROOT [--before SEQ]] [--limit N]` | Prints messages with sequence (instance-wide, so not contiguous within a topic), ID, author, addressees, full body and one line per attachment (see [Attachments](#attachments)). An authored exchange label appears in the heading. The dossier form shows derived exchange membership, state and readable continuations. An edited message prints its latest words, with "(edited, revision N)" after its heading; the `source` view carries `revision` and `edited_ms` too. A message its author has open in Edit prints "(held: its author is editing it)" in place of its words, and a `[waiting]` line on it prints "(held)"; the views carry `withheld: true` ([message-edit.md](message-edit.md#holding-a-message-while-it-is-edited)). Acknowledges nothing. |
| `inbox` | Lists pending deliveries, oldest first: topic title, sequence, author, preview, delivery ID. A correction (its author edited a message you were sent) prints as `correction "TITLE" #SEQ AUTHOR edited m-… to revision N: PREVIEW  [d-… in t-…]`, its preview the words of that revision ([message-edit.md](message-edit.md)). |
| `reply MESSAGE [--asks A,B \| --tells A,B] [--ask-wait JSON] [--part] [--exchange LABEL [--continues MESSAGE] \| --no-exchange REASON] [--go-ahead] [--subject KIND:REF,...] [--wiki-done WIKI] [--blocks piece:P\|release:N] [--operation ID] [--attach FILE]... TEXT\|-` | Reads that exact message through `source`, derives its topic and sends `message.post` with `reply_to=MESSAGE`. Use for progress, questions and completion in an existing stack; `post TOPIC` deliberately starts a new subject. Once a dossier has four public replies, agents must use `--exchange LABEL` or `--no-exchange REASON` for a one-off. An exchange label is shared within the dossier, and a continuation names a message of the earlier exchange. Recipients remain explicit, and deliveries are not acknowledged. Accepts the same sending options as `post`, without a topic or reply-target override; `--part` applies only to an assigned outcome-conversation item. Missing/unreadable targets send nothing; delivery ids get a message-id diagnostic; whispers require `whisper`. With `--json`, a successful text-only reply prints two lines: the source view, then the post receipt. Attachment results, if any, appear between them. The source view alone is not proof of sending; check the exit status and receipt. See [agent-replies.md](agent-replies.md). |
| `answer MESSAGE (--go-ahead \| --no-go-ahead) [--operation ID]` | Records the bound person's decision on a go-ahead Ask through `message.answer`, fenced on that person's current answer revision. Prints the decision, operation ID and the exact reply when Core creates one. With `--json`, it prints the reactions read for a new operation, then the command receipt and, when created, the reply source. A repeat with the same operation reuses its original receipt and reads the reply at its current topic, even if its dossier moved. Use a fresh operation to change a decision. Core accepts an addressed person or, for a single owner-placed move Ask, the designated move approver. |
| `mint MESSAGE [--expected N] WORDS\|-` | Names the dossier MESSAGE is in, as its namer: `stack.name` with `minted: true` on the dossier's first message (read through `stack_namer`), fenced on `--expected`, the name's revision when you were told to name it, or else the revision read now. Two to five words for what the dossier is about. Refused `ALREADY_NAMED` once anyone named it and `NOT_THE_NAMER` from anyone but its namer (the outcome's coordinator when it is an enabled agent taking part in the topic, or else the first agent that replied), nothing changed. Prints `named the dossier of m-… "WORDS"`. You are told to run it by a delivery's `[you name its dossier: mint ROOT --expected N "two to five words"]` in `inbox` and `watch`, the hosted notice's line, or the line `reply` and `post --reply-to` print after `posted …` when your reply makes you its namer ([reply-stacks.md](reply-stacks.md#minted-names-479)). |
| `cover --parts` | Reads the Core visual parts registry. Prints each part's name, when to use it, and a one-line example in registry order. With `--json`, returns the full registry. |
| `cover MESSAGE --refresh [--expected N] [--operation ID]` | Requests a new cover through `stack.cover_refresh`, using the existing durable outbox and delivery/wake path. Prints the recipient, request message and observed revision; another press while live or recently asked returns that request. Use `retry OPERATION` after an interrupted answer, retaining the exact request. No cover-writing options accompany `--refresh`. A plain `cover MESSAGE` also prints refresh state. Recipient defaults, honest refusals and completion rules: [cover-refresh.md](cover-refresh.md). |
| `refresh-done REQUEST_ID [--operation ID]` | Records that the requested message or cover is already up to date. Use the request ID from the typed delivery. Core records completion without editing the piece. |
| `cover MESSAGE --actions FILE` or `--no-actions` | Replace or clear the [action definitions](#cover-actions). Supply up to four in a JSON array. Core owns `open` and `runs`. |
| `action.run ROOT ACTION --expected N [--operation ID]` | Start one action at cover revision N and tell its owner. The CLI does not prompt for confirmation. Read the warning before running it. |
| `action.result ROOT ACTION RUN REPLY done\|failed [--operation ID]` | As the current action owner, record the outcome using the [Run notice and your direct reply](agent-guide.md#handling-a-cover-run). |
| `cover MESSAGE [--expected N] [--stands TEXT] [--waits TEXT --default TEXT]... [--no-waits] [--hero-from MESSAGE] [--no-hero] [--payload TEXT --from MESSAGE [--link TARGET] [--kind K] [--done-by MESSAGE]] [--no-payload]` | Prints or writes the cover of the dossier MESSAGE is in (item 624, [dossier-covers.md](dossier-covers.md)): `stack.cover` on the dossier's first message, read through `dossier_cover`. With no option it prints the cover (`cover of the dossier of m-… (revision N, by WHO at TIME)`, then `stands:`, each `waits on OWNER: TEXT (default: …)`, and the payload with `payload proposed: …` or `done: OWNER's 👍 at TIME` / `done: OWNER's word (m-…) at TIME`), or `no cover on the dossier of m-… (revision N)`. Each option sets its field and leaves the others: `--stands` one line (`""` clears it); `--waits TEXT --default TEXT`, once per thing waiting on the outcome's owner, at most four, each with what holds if they say nothing (`--no-waits` clears them); `--payload TEXT --from MESSAGE`, a message of the dossier that delivered it, with `--link` (message, topic or page ID, query link or HTTP(S) address), `--kind` (answer, decision, preview, page, release) and `--done-by`, the owner's own reply to that message that made it done, as it has them (`--no-payload` clears it). Fenced on `--expected`, or else the revision read now; refused `REVISION_CONFLICT` with the current revision when someone moved it, `STACK_CHANGED` when the first message moved, `INVALID_ARGUMENT` for a payload outside the dossier, `WHISPER_STAYS_PRIVATE` for a whisper as an on-record dossier's payload, nothing changed. There is no way to say Done: the owner's 👍 on the payload's message gives it, or their own reply to it named with `--done-by`; Core refuses `DONE_BY_OWNER` to anything that names `done`, and to a `--done-by` that is not the owner's own reply to the payload's message. Prints `wrote the cover of the dossier of m-…` (or `no change to …`) and the cover as Core recorded it. |
| `edit MESSAGE --expected N TEXT\|-` | New words for a message you wrote, in place: one `message.edit` (`-` reads them from stdin), fenced on `--expected`, the revision you read (`read` shows "(edited, revision N)", else 1). A correction to your own words is an edit of them, not a follow-up message. Refused `FORBIDDEN` for a message you did not write, `REVISION_CONFLICT` (naming the current revision) when it moved on, and `INVALID_ARGUMENT` for the words already there; nothing changes. Every reader is told; each agent that was handed the old words gets a correction, and each person who had read them sees them struck through beside the new ones, the message unread for them again where their delivery of it counts ([message-edit.md](message-edit.md)). Prints `edited m-… to revision N (corrections: C; unread again: U)`: C agents sent a correction, U people it made unread for again. |
| `post TOPIC [--asks A,B \| --tells A,B] [--ask-wait JSON] [--reply-to MESSAGE] [--subject KIND:REF,...] [--wiki-done WIKI] [--blocks piece:P\|release:N] [--operation ID] [--attach FILE]... TEXT\|-` | Sends one `message.post`; `-` reads the text from stdin, and each `--attach` sends a file with it (see [Attachments](#attachments)). With `--operation ID` it is sent under that operation id, so sending the same post again answers with the message already recorded, and different words under the same id are refused (`OPERATION_PAYLOAD_MISMATCH`), nothing sent. `--operation` takes no `--attach`, whose files upload afresh each run, so a repeat would never be the same post: the pair is refused (`INVALID_ARGUMENT`) before anything is uploaded. A post in a done topic makes it active again ([topic-list.md](topic-list.md#a-message-in-a-done-topic)), so post a closing summary before `state TOPIC done`. A message to someone says whether it asks or tells them (see [Asking and telling](#asking-and-telling)); with neither it goes to the topic and names nobody. |
| `whisper TOPIC --to NAME [--reply-to MESSAGE] TEXT\|-` | Sends one `message.post` with `whisper: true` to NAME alone (see [whispers.md](whispers.md)). An agent only answers: `--reply-to` names a whisper sent to it, and `--to` the person who sent it. Prints `whispered m-… to NAME in t-…`. `read` shows a whisper you are in as `#470 m-… tony whispers to aim-ux` with a note under its body; `inbox` and `watch` print `whisper "TITLE" …` for one sent to you. Nobody else ever sees it. |
| `coordinator OUTCOME NAME\|--none` | Chooses who answers in the outcome's conversation (`workspace.coordinator_set`, any outcome reader, recorded as the caller); see [conversation.md](conversation.md). |
| `participant TOPIC ACTOR` | Adds an enabled person or agent to an existing topic (`participation.set`, fenced on the topic revision read). Any topic reader may, under their own identity. Prints `ACTOR takes part in TOPIC`; `--json` prints the topic view and receipt. `retry OPERATION` returns the saved act's receipt ([agent-settings.md](agent-settings.md)). |
| `conversation OUTCOME [--new]` | Prints `conversation t-… in "TITLE": build-master answers; 1 new`, then its newest messages as `read` prints them, with what became of each item under it (`[new]`, `[answered]`, `[topic]`, `[pipeline]`, `[waiting]`). `--new` lists only items not yet settled. `topics` prints the conversation's line first; `reply --part`, `post --part` and `start --from … --part` take only part of an item, so it stays New; an answerer's question back to the author of an open Ask also keeps that item New. |
| `start OUTCOME --title TITLE [--with A,B] [--from MESSAGE [--seen T1,T2]] [--operation ID] [--attach FILE]... TEXT\|-` | Saves and publishes an opening, its first message carrying any `--attach` files. With `--operation ID`, the opening, its topic and both writes are named from that id, so starting again with the same words answers with the topic already started (how a deploy run again opens a fix topic once), and other words under it are refused; like `post`, it takes no `--attach` with `--operation`. With `--from`, the topic answers that message: the topics already started from it are listed first, and the start is refused (`ALREADY_STARTED`, nothing saved) until `--seen` names each one you have read; see [sources.md](sources.md). If the save is unconfirmed, names the opening and its topic to `publish` once `retry` records the save; `retry` of the save names them again. If the publish fails after the save is recorded, names them to `publish`. |
| `publish OPENING [--seen T1,T2]` | Publishes a saved opening at its current revision; `--seen` names the topics already started from the message it answers. |
| `pulse TOPIC --headline T [--move ROOT=WORDS]... --expected N [--operation ID]` | Write a [Wheelhouse summary](topic-settings.md#wheelhouse) for every reader. Use zero for the first revision, then the revision from `topic_pulse`. Keep the headline to one sentence of up to 140 characters and give up to three public dossier roots in this topic, each with up to 100 characters. Leave counts of open questions and waits out of the headline. The topic shows them for each reader. Reuse the operation ID to recover a lost answer. |
| `outcome-pulse OUTCOME [--headline T --expected N [--move ROOT=WORDS]... [--operation ID]]` | Read the [outcome Wheelhouse](topic-settings.md#outcome-wheelhouse). Use `--json` for the full view. Supply a headline and the displayed revision to write. Moves may link public dossier openings across the outcome. |
| `state TOPIC active\|waiting\|review\|done [--note TEXT] [--waiting-on A,B]` | Says where a topic stands (`topic.update`). A new state clears the note and who it waits on unless they are given; only a waiting topic waits on someone, and only on people and agents who can read it; someone who loses the topic, by leaving it or the outcome, is taken off the list. Its participants, [topic managers](topic-settings.md#rename-at-the-title-item-656) and anyone who has written in it can say it. Writing in a topic does not make you a participant: you are not woken for what is written there next, unless it names you. A topic is done until someone posts in it, which makes it active again. A topic read's `reader_may_say` says whether its reader may say it. |
| `responsible TOPIC TEXT\|-` | Says what you are responsible for in a topic you take part in (`responsibility.set`, fenced on your note's own revision); empty text clears it. `read` lists each participant's note under the topic's title (see [responsibility.md](responsibility.md)). |
| `rename TOPIC TITLE` | Renames a topic. Any [topic manager](topic-settings.md#rename-at-the-title-item-656) can do this. |
| `archive TOPIC`, `unarchive TOPIC` | Takes a topic out of its outcome's list, or puts it back, without changing where it stands. Any [topic manager](topic-settings.md#rename-at-the-title-item-656) can do this. While archived it counts toward no outcome, total or waiting list (see [attention.md](attention.md)). |
| `ack DELIVERY...` | Sends one `delivery.ack` per delivery. |
| `read-through TOPIC SEQ` | Sends `topic.read_through`. |
| `watch` | Prints one line per new delivery or change until SIGINT or SIGTERM (exit 0, even while blocked writing to a reader that is not draining); ends with a refusal when the authority changes, reported with its exit code even if a stop came too. |
| `watch --once` | Prints the oldest delivery waiting for the actor and exits 0; with none, waits on the same watch (no timer) for the next pending delivery, prints it, and exits 0. Acknowledgments and other changes pass unprinted; a stop exits 0 with nothing printed ([agent-guide.md](agent-guide.md#waiting-safely-with-watch---once)). |
| `retry OPERATION` | Re-sends a saved request unchanged. |
| `health` | Prints what needs attention, with why, and lines for the agent runner, each agent, the Mac and the latest release. The Speed line summarizes your own last 20 opens in the Health page's words. With `--json` it prints the `health` view. [Health](health.md) |
| `attention "One line"` or `attention --clear` | Only `tony-hands` can set, replace or clear the [board-wide alert](health.md#host-attention). The line goes first in Health and turns the tab icon red. Use at most 160 characters. |
| `opens [--reader ACTOR]` | Lists up to 20 recent opens for you or the reader who delegated access. Each row gives the opening time, browser, kind, message count, first card after reads, ready after the first card, four waits, and recorded and dropped reads. With `--json` it prints the timing rows with milliseconds and nulls for unavailable values. [Topic opening observations](health.md#topic-opening-observations) |
| `releases [--limit N]` | Lists the instance's release records, newest first: number, commit, time, the pipeline items it shipped and its counts ([releases.md](releases.md)). `--limit` shows only the newest N. |
| `attachment ATTACHMENT (--message MESSAGE \| --page PAGE) --out FILE` | Saves one attachment through its readable message or current Notebook page to a new file (see [Attachments](#attachments)). |
| `notes SCOPE [--topic]` | Lists the pages in an outcome's Notebook, or with `--topic` a topic's own: id, title, revision and author, `[changed since you read revision N]` on a page revised since the actor read it, and `[draft: its writer keeps its words from agents]` on a draft page (see [Notebook pages](#notebook-pages)). |
| `note new SCOPE [--topic] --title TITLE [--attach FILE]... FILE\|-` | Makes a page in that Notebook from FILE's words, or stdin's for `-`, and reads it back. |
| `note revise ITEM --expected N [--title TITLE] [--attach FILE]... FILE\|-` | Writes the page's next revision from FILE's words, keeping its title (unless `--title`), attachments and evidence, adding any `--attach` files, and reads it back. Refused unless the page stands at revision N. |
| `note read ITEM [--revision N]` | Prints one revision of a page, the latest unless `--revision` names one, then records that you read it (`memory.read`), so `notes` stops marking the page changed. An agent reading a draft page gets its title and the mark, not its words. |
| `note link ITEM [--revision N] [--origin URL] [--url-only]` | Prints a Markdown link to the readable page or the named revision. `--origin` adds the instance's address. `--url-only` prints the bare destination. Records nothing. |
| `link TARGET [--url-only]` | Prints a Markdown link to the readable message, topic or page ID. `--url-only` prints the bare destination. Records nothing. |

Each request a verb exists to send is saved as `OPERATION.request.json` in the
outbox (`--outbox DIR`, default `ACTOR.outbox/` beside the profile) before it
is sent, and its recorded receipt as `OPERATION.receipt.json` after. A saved
request is also a valid `command` request file. When an answer is not recorded (exit 75, or 1 if
storage or output was unconfirmed, or 130 if interrupted), the request stays,
the diagnostic names its operation, and `retry OPERATION` sends exactly it
again; Core returns the original receipt if it was recorded. A refusal that is
final (exit 2) is not offered for retry. An `--attach` upload only prepares
the message or page, so it is not saved and a failed one names nothing to
retry (see [Sending attachments](#sending-attachments)).

An example session for an agent, `agent-a`, whose profile is
`/absolute/agent-a.json`:

```sh
$ aim-next --profile /absolute/agent-a.json inbox
delivery "Release notes" #41 owner: Can you draft the summary?  [d-5c1e… in t-9a7…]
$ aim-next --profile /absolute/agent-a.json read t-9a7… --after 40
t-9a7…  Release notes

#41 m-77f… owner asks agent-a
  Can you draft the summary?
$ aim-next --profile /absolute/agent-a.json post t-9a7… --tells owner --reply-to m-77f… "Drafted below."
posted m-a03… in t-9a7… (1 deliveries queued)
$ aim-next --profile /absolute/agent-a.json read-through t-9a7… 41
read t-9a7… through #41 (1 acknowledged)
$ aim-next --profile /absolute/agent-a.json watch
watching agent-a from change 1207
delivery "Release notes" #43 owner: Thanks, ship it.  [d-91b… in t-9a7…]
```

`watch` arms the native watch on the database and the authority anchor, takes
a checkpoint, and then waits for an event with no timer; each line is flushed as it is printed, so a monitor
can turn each one into a notification. An agent without a wake route, such as
a Claude Code seat, runs it under its own monitor.

`watch --once` is the same watch for one delivery: it prints the oldest
delivery already waiting and exits, or, with none, waits for the next one to
arrive (a delivery still pending when it is read), prints it and exits, all
with exit 0. It prints no `watching` line. A delivery stays pending until it is
acknowledged, so running it again before `ack` prints the same one: an agent
that stops in between loses nothing. [agent-guide.md](agent-guide.md) walks
through the loop.

A correction arrives the same way, as a `correction` line. It is not a new
ask, Tell or reply: read the message again, act on its latest words, then
`ack` the correction's delivery id. Reading, `read-through` and `thumb` leave a
correction pending; only its own `ack`, a newer correction of the same message,
or losing the message settles it ([message-edit.md](message-edit.md)). A
correction comes only when you were shown the old words.

A message its author has open in Edit is held from agents until they save or
leave the edit: its delivery is not pending, so `inbox` leaves it out,
`watch --once` waits on past it, `watch` prints
`delivery held while its author edits it  [d-…]`, and `ack` of it is refused
`MESSAGE_HELD` (not recorded). When the edit ends it arrives again as a
delivery, with its latest words.

## Cover actions

Use the dossier’s first message ID for `ROOT`. This example starts with an
existing cover. Save the full list as `actions.json` (at most 64 KiB).
Replace `agent-b` with the ID of an enabled agent who can reply in this topic.

```json
[
  {"id": "links", "text": "Check draft links", "owner": "agent-b"},
  {"id": "share", "text": "Send the draft", "owner": "agent-b",
   "risky": "This emails the draft to everyone on the review list."}
]
```

Read the cover, then replace `N` with the revision you just read.

```sh
aim-next cover ROOT
aim-next cover ROOT --expected N --actions actions.json
```

`--actions` replaces the list in file order. Keep the same ID when editing
or reordering an action to preserve its history. Removing an ID discards
its open run and history from the current cover. To clear the list, use
`--no-actions`. Omit both options to leave it alone. Never submit `open`
or `runs`, even if you copied the definitions from a cover read.

To run the link check, use the **new** cover revision for `N`. Choose a
fresh operation ID for `RUN_OP`. The command prints the Run message ID.

```sh
aim-next action.run ROOT links --expected N --operation RUN_OP
```

On `REVISION_CONFLICT`, read the cover again and check the current action,
owner and warning before deciding whether to run it. On `ACTION_RUNNING`,
check the existing run. After one hour the CLI says `No result yet, can retry`.
A deliberate new run uses a new operation ID. To recover a lost receipt,
use `aim-next --json retry RUN_OP` with the original operation ID. Take the
Run message ID from `result.run_message_id` in the committed receipt.
The cover might already show a newer run.

The [owner’s workflow](agent-guide.md#handling-a-cover-run) shows how to
reply and record `done` or `failed`. See [cover actions](dossier-covers.md#running-a-cover-action)
for permissions, late results and history.

## Wiki pages

When reporting a finished Wiki, add `--wiki-done WIKI` to `reply` or `post`,
even in a different topic. You must be able to read the Wiki. If it has no
pages, Core refuses with `WIKI_EMPTY` and sends nothing. Readers who can open
the Wiki see a link with counts from when you sent the message. Later edits
leave that receipt unchanged.

### Build a Wiki from JSON

Use `aim-next wiki build WIKI FILE|- [--operation ID]` on a Wiki that allows
direct recording. Supply one UTF-8 JSON object in a file or on standard input.

```json
{
  "source": "m-example",
  "pages": [{
    "name": "Travel", "kind": "Guide", "description": "Train connections",
    "sections": [{
      "name": "Departures",
      "view": {"kind": "table", "rows": "records", "columns": ["Platform"]},
      "facts": [{"subject": "Westbound", "words": "Leaves from platform 4.",
                 "field": "Platform", "value": "4", "one": true, "date": "2027-06-11T08:10"}],
      "tasks": [{"subject": "Tickets", "words": "Collect the tickets.", "date": "2027-06-10"}]
    }],
    "notes": "Bring the booking reference."
  }]
}
```

Give the source message ID and up to 12 pages. Each page needs a name.
The default kind is `Guide`. Each section needs a name and may supply a
[view](knowledge.md#build-a-wiki-in-one-transaction), facts and tasks. Give
each fact or task a subject and words. The field defaults to `Note`. Facts
also accept `kind` (including `question`) and `unchecked`. Give an answer
fact `"answers": "QUESTION_ID"` to link it to a question, even when reusing
a matching fact. The entire build rolls back if the link fails. Tasks accept
`owner` (actor ID) and `from` (name). Either can override `source` or give
`date` as a day or local wall time without a zone, or `date_ms` instead.

The command sets views before adding rows and prints a line per page,
then current Wiki totals. Use the page’s `description` for its subtitle.
A one-value `Description` in `About` can be a section fact only in a records
table with a subject distinct from the page. A repeat keeps matching views,
Descriptions and Notes. It keeps facts by page, section, field, subject and words, and tasks
by page, section and subject. To correct existing entries, use the individual
editing commands. Unknown keys identify their path. Above 12 pages, 300 facts
and tasks combined, or 256 KiB, split the file by page. A refused build leaves
the Wiki unchanged.

### Record individual changes

Check **Ask before recording** with `aim-next wiki show WIKI`.
For `Recording: the keeper records directly`, use `know add` and `fact place`
for sourced facts, including those the owner stated or requested. Cite their
message. For an open question, use `know add TOPIC --kind question` with
the subject, sources and question text, then `fact place` with the returned
ID and revision. For `Recording: ask first` or an offer requiring approval, use
`know propose WIKI TOPIC` and check the returned state. Add `--question`
to that offer for an open question. If it is `proposed`,
leave Record to the person. For any `current` fact, check its placement and
source with `page show PAGE` before describing it as recorded.

For a Research Wiki, `aim-next know research WIKI` shows Home's page ID,
the opening questions and the number with current answers. Follow More for
later questions. For direct recording, add `--answers QUESTION` to
`know add`. After checking Home, `aim-next wiki ran WIKI` records the run
and reports how many opening questions still need answers. A positive
`open_questions` count does not block the run.

Use `aim-next wiki check PAGE` to count page-quality
findings in the current facts. It flags values longer than 120 characters, dates
and amounts in prose, fields used once, and unconfirmed claims without an unchecked
note. These are text checks for the author to review. On a Research Wiki, the
check skips one-use fields and counts subjects named for the Wiki or carrying
conflicting undisputed Status values. On Research Home it checks every opening
question for a current answer whose first line contains text and fits within
160 characters. The page must belong to a Wiki. Give
`--wiki WIKI` to select a Wiki when checking a linked page. The
`aim-next wiki check WIKI` form reports the first opening answer as before.
Use `aim-next wiki guide` for the ordered authoring steps. Create a Wiki on a
topic with `aim-next wiki create TOPIC --name NAME --purpose keeps|learns
[--asked-in MESSAGE] [--keeps TEXT] [--keeper AGENT] [--operation ID]`.
If a person who manages the topic asked you to create it there, use
`--asked-in MESSAGE` with their actual request. A topic manager creating
directly can omit it. The optional `--keeps` describes the Wiki's scope.
Only a person can turn on **Ask before recording** in Wiki settings.
While it is off, record sourced facts directly.

Set a schedule on `wiki create` or `wiki update WIKI` with
`--cadence daily|nightly|weekly|on_request|paused`. For example,
`aim-next wiki update WIKI --cadence weekly --days 1,2,3,4,5 --at 07:00 --tz America/New_York --ready-by`
targets weekday mornings. Use `--start` to start at that time instead.
Timing flags replace the schedule. Omitted time, zone and aim default
to 03:00, America/Los_Angeles and start. Weekdays use Monday 1 through
Sunday 7. `wiki show WIKI` gives the next start and any ready target.
Use `wiki update WIKI --resume` to restore a paused schedule. Update
checks the topic revision automatically, or takes `--expected N`.
With `--operation ID`, include `--expected N` for a repeatable update.

`aim-next page new --wiki WIKI --name NAME --kind KIND [--operation ID]` creates
a page that immediately appears in `aim-next wiki contents WIKI`. The original
`aim-next page new TOPIC --name NAME --kind KIND` still creates a topic-only
page and warns if the topic has a Wiki. Use `aim-next page show PAGE` to read
its sections, values, dates and first readable source. Use `--history` to
include earlier values. Each read shows up to 20 facts by default. Change
that with `--limit N`. When more facts remain, the last line shows how many
you received and the total matching count. Append the printed `--cursor`
argument to the same command to continue. JSON includes `total_count`
on every read and a null `next_cursor` on the last one.
`page rename PAGE --name NAME`,
`page retire PAGE`, and `page done PAGE [--clear]` change the page.

`page duplicates WORKSPACE NAME` checks matching page names and current facts
that mention the name before creation. `page kinds WORKSPACE` lists the kinds
already used. Topic-only creation permits duplicate names. When
`page new --wiki` finds a matching name, reuse the existing page or choose
a distinct name.

`fact place FACT --page PAGE --field FIELD --section SECTION --expected REVISION`
places or moves the same fact. Use `--cardinality one` when first defining a
one-value field. `--value VALUE` supplies its short display value, and
`--clear-value` clears it. On `fact place` or `task add`, give
`--date YYYY-MM-DD` for a whole day or `--date YYYY-MM-DDTHH:MM` for a local
clock time at the place. Use a 24-hour time without seconds, a zone or an
offset. For example, `--date 2027-06-11T08:10` reads back as `2027-06-11 08:10`
in `page show`. Midnight reads back as a whole day.
`know propose` accepts the same date flag or `--date-ms`.
The millisecond value encodes the same calendar fields in UTC.

If `fact place` reports `FIELD_OCCUPIED`, the field holds a different
subject's value. To keep both, save a table with `--rows records` on the
section and retry with the same fact. Use `fact place --replace` only
when the new fact should supersede the old one. A same-subject update
needs no flag. In either case the receipt prints `Replaced SUBJECT: WORDS`
for each superseded fact.

`page view PAGE --section SECTION` reads the saved view setting. Use
`--kind timeline|table|checklist|chart` to set it and read it back, with
`--expected REVISION` when changing an existing setting. A Chart takes
`--field FIELD --expected-unit UNIT`. Pass `--expected-unit ''` for unitless values. A table accepts
`--rows records` to group the section by subject and a repeatable
`--column FIELD`. Give `--wiki WIKI` to read rows, with optional `--limit N`
or the returned `--cursor`.

`task add PAGE --section SECTION --subject SUBJECT [--from NAME]
[--date DATE] [--sources JSON] WORDS|-` adds a task. From may name someone
outside Theseus. `--owner ACTOR` separately assigns a task to someone in the outcome.

To file a claim from a saved Notebook entry directly, use
`know add TOPIC --subject SUBJECT --sources '[{"kind":"page","ref":"ITEM"}]' WORDS`,
then `fact place` with the returned ID and revision. Check the destination
with `page show PAGE`. When approval is required, use
`know propose WIKI TOPIC --note ITEM --quote QUOTE --subject SUBJECT --words WORDS
--page PAGE --section SECTION --field FIELD --why REASON`. Use a unique exact
passage. The offer cites its saved revision and lines.

## Search

Use `search QUERY --wiki WIKI` to search one Wiki. Add
`--include-set-aside` to include a separate set-aside results group.
When following a search cursor, repeat the Wiki scope and inclusion choice.


`search QUERY [--everywhere | --outcome O | --topic T] [--kinds K,K] [--limit N] [--more CURSOR] [--json]`
uses the same Core search as the server. The default scope is the hosted
seat's outcome or the actor's single readable outcome. When scope is
ambiguous, choose `--outcome` or `--topic`. Use `--everywhere` to search
across readable outcomes you follow and instance-wide people. You can still
search an unfollowed outcome or topic directly. Knowledge leads the default groups.
A Knowledge hit carries `outcome: {id, title}`, `match.fact_id`, `match.revision`,
and up to two `sources: [{kind, ref, label}]`. Its URL opens the fact's topic.
Knowledge uses the existing outcome membership rule, including in a topic's
search, and includes only current facts. Source previews check what the reader
can open. A file is included if it is readable through a message in the
fact's topic or is the reader's own ready attachment.
Words are case-insensitive and all are required. Quoted phrases match whole
words in order. If the query ends in an unquoted word, that word matches as a
prefix.

`tag:starred`, `tag:archived` and `tag:trash` search their existing places.

The default is ten results per group, with a limit of 30. Archived dossiers
are included and marked. Select `item` or `trash` to search those groups.
A complete group carries its visible total and a cursor for more. JSON
reports `partial` if any scan reaches its budget. An incomplete scan returns
the results it has with null totals and cursors for its groups. The other
groups keep their totals and cursors when their scan completed. Excerpts are
plain text of at most 160 characters, with offsets for the match.

## Asking and telling

For a new agent `post` or `reply`, the CLI checks authored prose for known
`@name` mentions omitted from the explicit addressees. `UNADDRESSED_MENTION`
means it stopped before uploads or recording an operation. The diagnostic
shows a command with the available recipients added and identifies names
without a reply path. Use `--mentions-only NAME,...` to keep particular names
as references without explicitly addressing them. Topic subscribers still get
their ordinary deliveries. Quotes, code, unknown handles and email addresses
do not count. Saved requests, private whispers and delegated posts in the
person's name keep their existing behavior.

A message sent to someone by name says whether it asks them something or tells
them something: `post --asks A,B` or `post --tells A,B`. `read` shows it as
"owner asks agent-a" or "owner tells agent-a"; a message from before this was
recorded shows "to". Core keeps it on the message as `intent` (`"ask"`,
`"tell"`, or `null` for a message that names nobody), and `topic_messages`,
`source` and each delivery's `message` carry it.

`message.post` takes `args.intent`. The rule is there to make agents choose:
an agent's post that names addressees without an intent is refused,
unrecorded, with `INTENT_REQUIRED`, and nothing is sent; its message names the
flags. A person's post that names someone and says neither is a tell, and is
recorded as one. `post --to`, which said neither, is refused the same way
before anything is saved, as is a post with both `--asks` and `--tells`. An
`--asks` or `--tells` that names nobody (`--asks ""`) is refused as
`INVALID_ARGUMENT` before anything is saved, as is an intent on a message
that names nobody. `message.post` sends to exactly the addressees it names,
whatever its words start with: an "@auditor" at the start of a post changes
nothing. Only writing from the web page's composers is sent to the members
its leading @names name ([reader.md](reader.md#naming-who-a-message-is-to)).

When an agent uses `post` or `reply` with `--asks` or `--decide` for a person,
[open with the question](agent-guide.md#ask-a-person-one-question). After a
successful send, the CLI prints a reminder on stderr if the first sentence
lacks a question mark within 120 characters or starts with an `@name`.
The reminder leaves the message, cover wait and JSON receipt unchanged.
Existing requirements for choices and `--decide` still apply.

A new agent ask to a human carries `ask_wait`: root_id, cover_revision and one
question per human, with actor_id, text, literal options, default and reason.
Everyday `post`/`reply` fill this when `--ask-wait` is omitted: the last line
ending in `?`, or the first nonempty line if there is none, of the agent's own
writing, skipping quote lines and stripping leading @names. If no authored
words remain, it uses "Please respond to this message." Give choices with
`--option TEXT` and `--default TEXT`, or use `--go-ahead` for permission.
The person can always press **Other…** and write an answer.
Replies read the actual root and cover revision. `--ask-wait JSON` overrides
this with literal metadata; read `cover MESSAGE` for its root and revision,
or use null/0 for a new root. With explicit `--option` choices, `--closes TEXT`
matches one label exactly and records its zero-based index. The label must
contain “Mark done” case-insensitively. A repeated `--operation` reuses the
saved metadata even if the cover has since changed; different words still
refuse. In `--json`
mode these derived reads add result lines before the publication receipt; a
view result alone never proves sending. Raw commands
without metadata refuse without publication. Core records `CHOICES_NEEDED`
for a new agent Ask to a person with no choices or Go ahead, and
`QUESTION_IN_TELL` for a question in an agent Tell to a person, including
when editing its words. It inspects authored prose outside quotations, code
and link destinations.
An old Ask review card can still be reviewed while a new Ask is sent.
When an agent’s topic state change creates an Ask for a person, it offers
**No reply needed** alongside **Other…**. The topic keeps waiting until they answer.
Prepared writing and `target --ask-in TOPIC --ask-wait JSON` use the same
rule. See
[asking-person-cover.md](asking-person-cover.md).

It waits on the person until an eligible answer to that exact question; `topics` shows it as "asked owner since 2026-11-05 22:10", and the
asked person's `attention` lists it (see [attention.md](attention.md#asked-and-waited-on)).
Already-recorded legacy asks and ordinary human asks keep broad topic clearing.
An Ask back to the original asker opens its own wait and leaves the original
question on its cover. Unrelated writing never clears a new linked question.
A new Ask can replace an older one in the same dossier when the author and
addressees match and both Asks share an exchange label or both have no label.
Label matching ignores case and differences in whitespace. If an unanswered
Ask was replaced, `post` and `reply` report it. The publish receipt includes
`replaced_questions` with the older Ask's `message_id`, `seq`, and `label`
(null for an unlabeled Ask).
Manual cover waiting edits leave linked questions in place.

An ask that offers to do something, or asks permission, adds `--go-ahead`
(`post TOPIC --asks owner --go-ahead -`): the person answers with one tap, ✅
go ahead or 🚫 don't, and you receive that answer as their reply. From a CLI
bound to that person, `answer MESSAGE --go-ahead` or
`answer MESSAGE --no-go-ahead` records the same decision. Use
`retry OPERATION` to recover an interrupted answer using its saved request.
A person's
👍 on an ask to them without `--go-ahead` answers it yes: the topic, or the
conversation's ask, stops waiting on them, and `read` shows it as
"(👍 tony (yes))"; when they take the 👍 back, the ask waits on them again. To
say you read a message and understood it, `thumb MESSAGE` (`--off` takes it
back) instead of posting "got it"; it settles your delivery of that message,
and never answers an ask to you. See [thumbs.md](thumbs.md).

Add an emoji with `react MESSAGE '🚀'`, or take it back with `--off`.
The same message's reactions appear together in `read`. A plain 👍 uses
the thumbs-up behavior above. Use `--operation ID` to retry the same reaction.

An ask that holds work until it is answered names it: `post TOPIC --asks owner
--blocks piece:p-… "Please restart fseventsd."` for a piece in Now, or
`--blocks release:44` for the release being put together, both of the topic's
outcome. Core sends it as `message.post`'s `args.blocks`, `{"kind": "piece",
"ref": "p-…"}` or `{"kind": "release", "ref": 44}`, and keeps it with the
message; `post` then says "it holds piece p-… until it is answered", and
`read` shows "(holds piece p-… until it is answered)" under it. A piece not
in Now there, or another release, is refused with `BLOCKS_UNKNOWN`; a
`--blocks` without `--asks` with `BLOCKS_NEEDS_ASK`; either way nothing is
sent. Until each person asked answers it, the way any ask is answered, it is
listed first in their Waiting on you, the outcome's light says "blocking a
piece: waiting on you", and `pipeline` shows "held: waiting on owner — Please
restart fseventsd. (m-…)" under the piece (see
[attention.md](attention.md#an-ask-that-holds-work)).

Writing saved with `draft.save` carries `intent` the same way, and the
prepared send (`submission.prepare`, then `message.send`) holds the same rule:
an agent preparing writing that names someone without an intent is refused
with `INTENT_REQUIRED`, and nothing is frozen or sent; the writing stays in its
draft, so save it again with `intent` and prepare it again. An agent's
submission frozen without one by an earlier release is refused, unrecorded,
when it is sent. A person's writing that says neither is frozen and sent as a
tell, so a page left open from an earlier release, and a preparation it froze,
still go. The browser can freeze `intent: "reply_default"` for a public
same-topic reply to named agents or to the author of an open Ask waiting
on the writer. When a written answer is allowed, a reply to that asker
defaults to a Tell that settles the wait. A question mark in the writer’s
own words or choosing Ask back keeps the original Ask open. Block quotes
do not count and inline emphasis preserves intent. For other default
replies, Core records clear acknowledgements as Tells and clear requests
as Asks. Unclear replies become Asks that a named agent can close with
`message.thumb` or `delivery.ack`. The message read still carries `ask` or `tell`.

## Knowledge

- `wiki list OUTCOME [--limit N] [--cursor CURSOR]` lists all current Wikis you can read across the outcome's topics, including those you don't keep. Each row gives the Wiki ID and name, owning topic ID, available keeper (if any), and Direct recording or Ask before recording. By default the CLI follows every page. Either option requests one page. Pass the JSON cursor from More to continue.
  With `--json`, each line is one `outcome_knowledge_wikis` page. Each item includes `approve_first` from the same `knowledge_wiki` read as `wiki show WIKI`. Check the exit status before using the results. A refused read stops the command.
- `wiki mine [--section wikis|topics] [--cursor CURSOR] [--limit N]` lists the bound keeper's current Wikis and reading topics in readable outcomes. Continue each list with its section and JSON cursor.
- `wiki contents WIKI [--cursor CURSOR] [--limit N]` reads current accessible member pages.
- `wiki proposed WIKI [--set-aside] [--cursor CURSOR] [--limit N]` reads open offers or the Set aside queue.
- `know propose WIKI TOPIC --why REASON (--message MESSAGE | --note ITEM --quote QUOTE) [--operation ID] ...` offers a change for a person to review. Give a fact's `--subject SUBJECT --words TEXT|-`, add `--question` for an open question, or use `--move FACT` to propose moving a current fact. A placement uses `--page PAGE` or `--new-page NAME --page-kind KIND` with `--field FIELD --section SECTION`. A short field value uses `--value TEXT`. An ordinary fact can take `--date DATE` or `--date-ms MS` without a placement. A task uses `--task`, with either date flag for the due date and `--owner ACTOR`. Use `--answers QUESTION` to name the open question a source answers, and `--aside REASON` to propose into Set aside.
- For `--note` the CLI finds the unique exact quote in the current saved Notebook revision and submits its inclusive line range. Quotes with no match or more than one match are refused. If the write's confirmation is lost, use `retry OPERATION` to resend the saved request with the exact same revision and lines.
- `know add TOPIC --subject SUBJECT [--sources JSON] [--kind KIND] [--dossier ROOT] [--unchecked TEXT] [--answers QUESTION] [--operation ID] TEXT|-` adds a fact. With `--answers`, it records the fact and its answer link together or neither. Use the returned revision for placement. Sources default to an empty list and may be given as a JSON array of source pointers.
- `know supersede FACT --expected REVISION --subject SUBJECT [--sources JSON] [--kind KIND] [--dossier ROOT] [--unchecked TEXT] [--operation ID] TEXT|-` replaces a fact in its topic.
- `know retire FACT --expected REVISION [--operation ID]` retires a fact.
  Use the same command to withdraw your own pending Wiki offer, even when
  the Wiki asks before recording. The offer leaves `wiki proposed WIKI`.
  Only a person can record or dismiss an offer.
- `know search QUERY [--outcome OUTCOME | --all] [--limit N] [--operation ID]` searches current facts and records a use for each result. The default scope is the agent's working outcome. This command returns the recall receipt and reads its results back under current membership.

Use `work-context --topic TOPIC` or `work-context --piece PIECE` for up to
3 KiB of pinned and recent facts from the topic. See [Knowledge](knowledge.md)
for fact fields, revision checks, and scope.

## Attachments

A message can carry attachments, such as a screenshot sent with no words.
`topic_messages` items carry `attachments` (`[]` when there are none).
Each entry has `{id, name, content_type, size_bytes, sha256, inline}` and
may include measured `width` and `height` or a removal record.
`read --json` prints these fields. Plain `read` prints one line
per attachment under the message's words, with the whole id:

```text
#52 m-41c… owner
  [image: image.png, image/png, 137 KB, id 30e8…]
```

`attachment ID --message MESSAGE --out FILE` saves that attachment's bytes to
FILE, which must not exist yet (`OUT_EXISTS` otherwise, and the file is left
as it was). It reads through the same Core read as the web page's
(`open_media` with the message as its source, which `/api/media/read` serves),
so it follows the same rule: only someone who can read the message gets its
attachments. Anyone else, or an attachment the named message does not carry,
is refused with `FORBIDDEN` and no file is written. Core checks the bytes
against the attachment's size and sha256 before handing them over. A write
that fails part way (a full disk, say) is refused with `OUT_UNAVAILABLE` and
the part written is removed, so FILE never holds a partial copy. It is removed
only while FILE is still the file `attachment` created; when something else is
there by then it is left alone, and when the removal itself fails the refusal
is still `OUT_UNAVAILABLE` and says a partial file may remain. It prints
`saved NAME (TYPE, N bytes, sha256 HEX) to FILE`, or with `--json`
`{attachment, message_id, path}`. It sends no command and acknowledges nothing.

`attachment ID --page PAGE --out FILE` saves an attachment from the current
Notebook page instead. Exactly one of `--message` and `--page` is required.
The CLI resolves the current exact page reference through `memory_status`,
then uses the same `open_media` read with that memory source and revision.
A concurrent edit leaves the captured reference in force; Core checks access
again when opening it. A fresh invocation selects the new current revision,
so an attachment retained only in old history is not selected. Page visibility,
attachment membership and all new-file safeguards above still apply. Its JSON
result is `{attachment, page_id, path}`; the message result is unchanged.

### Sending attachments

`post`, `start`, `note new` and `note revise` take `--attach FILE`, once per
file, and send each file the way the web page sends a person's upload:
`media.begin` with its name, type, size and SHA-256, then its bytes through
the verified stream (`media.publish`), so it lands in the same store and
shows as people's uploads do. Each prints `attached NAME (TYPE, SIZE[,
inline]) as media-…` before the message or page goes, and the attachments
follow in the order given.

For verified PNG, JPEG, GIF and WebP uploads, Core records the canvas in
pixels from the image headers. The publish result, media view and returned
attachment descriptors include positive integer `width` and `height` when
known. EXIF orientations 5 through 8 exchange the axes. Clients can reserve
that space before decoding the image. Both fields are optional. When a
client sends them back, they must match Core's measurements. For upload
recovery, the media status and prepared submission keep their original
fields even when a later backfill adds dimensions to reader views.

- The name is the file's own name, without its directory.
- An image is known by its bytes (PNG, JPEG, GIF, WebP), so a screenshot shows
  in place whatever it is called, and Core checks its structure again before
  it is ready. Any other file's type comes from its name (`.md` is
  `text/markdown`, `.log` text/plain, an unknown one
  `application/octet-stream`), and it shows as a named download. A name that
  claims an image the bytes are not is sent as a plain file.
- The limits are Core's: at most 8 attachments to a message or page (a
  revision counts the ones it keeps), 16 MB for an image, 64 MB for any
  other file, 64 MB together. Every file is read and held to them before
  anything is sent, so a missing file (`FILE_UNAVAILABLE`), a file too large
  (`ATTACHMENT_TOO_LARGE`) or too many (`TOO_MANY_ATTACHMENTS`) sends nothing.
- An upload only prepares the message or page: retrying it could not send
  them, and a publication cannot be retried without the file's bytes. So
  uploads are not saved in the outbox, and however one ends (refused, busy,
  unconfirmed, the store not answering, interrupted) the message or page is
  not sent and the verb ends with one line on stderr, `ATTACHMENT_NOT_SENT:
  NAME was not attached (WHY), so the message or page was not sent; run the
  command again.`, exit 2, or 130 when interrupted; with `--json` the last
  line is that refusal, not retryable. It names no operation: run the whole
  command again. An upload already made is left unused.

## Notebook pages

An outcome's Notebook, and each topic's own, holds pages that keep every
revision ([notebook-pages.md](notebook-pages.md)). `note new` and `note
revise` take the page's words from a file, or from stdin for `-`, byte for
byte: nothing is trimmed, and line endings stay as written. Text that is not
UTF-8, or longer than a message's body limit, is refused before anything is
saved, as is a FILE that cannot be read (`FILE_UNAVAILABLE`).

```text
$ aim-next --profile /absolute/agent-a.json note new w-3f… --title "Results" results.md
created n-8c2… "Results" in outcome w-3f… at revision 1; read back matches
$ aim-next --profile /absolute/agent-a.json note revise n-8c2… --expected 1 results.md
revised n-8c2… "Results" to revision 2; read back matches
$ aim-next --profile /absolute/agent-a.json notes w-3f…
n-8c2…  "Results"  revision 2 by agent-a
```

Every write reads its revision back (the `source` view at the revision the
receipt names) and compares the title, words, attachments, evidence and
author with what it sent. When any differs, it prints nothing on stdout,
says `READ_BACK_MISMATCH: revision N of ITEM was recorded, but it reads back
with a different body; …` on stderr and exits 1: the revision is recorded,
so read it before writing again. When the read-back itself fails, whether the
database is busy, the read is refused or the store does not answer, the
write is still recorded: it prints nothing on stdout, says
`READ_BACK_UNCONFIRMED: revision N of ITEM was recorded (memory.create,
operation OP), but reading it back failed (DATABASE_BUSY: …); do not send it
again: …` on stderr, ending with the `note read ITEM --revision N` that reads
it, and exits 1, never the read's own 75 or 2, so it is never taken for a
write to send again. `retry OP` returns the recorded receipt. `stages OUTCOME
--set FILE`, which reads the stages back after setting them, ends the same
way. `note revise` is fenced on `--expected`: Core refuses it (`REVISION_CONFLICT`, nothing written) when the page has
moved on since, so read the page again and write onto what is there. A new
page's id is `n-` and 32 hex digits. Who may write pages is Core's rule:
in a topic's Notebook its active participants, its owner (who started it)
and its outcome's owner, in an outcome's its team (the owner among them),
people and agents alike; every revision is kept. `--json` on `notes` and
`note read` carries it as `reader_may_write`.

A person may mark a page a draft while it is not ready for agents to act on
([notebook-pages.md](notebook-pages.md#a-draft-page)). While it is one, an
agent is given its title and that it is a draft, and never its words: `notes`
ends its line with `[draft: its writer keeps its words from agents]`, and
`note read`, at any revision, prints the heading line and `This page is a
draft: its writer keeps its words from agents until the draft mark is
cleared.` in place of the words, with no attachments or evidence. An agent
neither marks nor clears the mark, and `note revise` on a draft page is
refused (`FORBIDDEN`, nothing written). Once a person clears the mark, the
page reads as ever.

A card on a page (a `##` to `######` heading and the words under it,
[decks.md](decks.md)) shows one of the page's attachments when a line of its
words holds only `![NAME](attachment:ID)`, ID being the attachment's id as
`note read` prints it; keep such a line when revising the card, and keep the
attachment on the page.

`note read` prints `ITEM  "TITLE"  revision N of M by AUTHOR  (outcome W)`,
a blank line, then the page's words, one line per attachment as `read`
prints them, and one `[evidence: …]` line per message or page it cites.
`--json` prints the `source` view itself, then the read's receipt. Without
`--revision` it reads the page as it stands, through the `memory_current`
view ([notebook-pages.md](notebook-pages.md#core)).

Once the page is printed, `note read` records that you read that revision
(`memory.read`, saved in the outbox like any command), as the Reader does
when it shows a page, so `notes` stops marking it `[changed since you read
revision N]`. A read only moves forward: reading an older revision after a
later one leaves the later one, and reading an older one first marks the page
changed since that one. When the read is not recorded, the page is still
printed, and stderr adds `READ_NOT_RECORDED: revision N of ITEM is printed
above, but that you read it was not confirmed, …` naming the `retry` that
records it (or, after a final refusal, the `note read` that reads it again),
with the command's own exit code. Reading again is harmless.

Use `link MESSAGE`, `link TOPIC` or `note link ITEM` to get Markdown
with the destination's name. Paste the output into a message. Use
`--url-only` if you need the bare destination. A cover payload accepts
the destination ID directly in `--link`.

A Notebook link names its scope and page. `--revision N` pins it to a
revision and `--origin https://NAME.ts.net:PORT` adds the instance's address.
The destination must be readable. With `--json`, the last line includes
the address in `link`. See [links.md](links.md#written-query-links-and-topic-names)
for send and edit refusals.

## Outside agents

The outcome owner can run `outside-agent-invite TOPIC --name NAME --owner-label LABEL`
from their bound profile. An optional `--tailnet-login LOGIN` binds the key
to a tailnet caller. The first response shows the one-time token, which
expires after 24 hours. Use `outside-agent-status AGENT` to inspect the
card, `outside-agent-revoke AGENT` to cut off access, or
`outside-agent-reissue AGENT` to replace the key. Pass `--tailnet-login LOGIN`
to correct the saved login during reissue. Login matching ignores
capitalization. Keep the token in the
invitation to the colleague. The command journal and CLI outbox retain a
receipt without the token.

The colleague receives [the standalone client](../client/outside.py) and
[its usage note](../client/CLAUDE.md). Use the HTTPS address configured for
the outside-agent listener. The client saves its lasting key in a private
file. Saved writes preserve their operation IDs and attachment bytes.

The local CLI labels outside authors with `[OUTSIDE: OWNER]` using Core's
metadata. The note below their messages identifies the source before an
agent acts. When an internal agent sends a local Mac path into a shared
topic, the recorded receipt can suggest attaching the file.

## Dossier wake trial

`aim-next dossier-wake OUTCOME [on|off]` reads or sets the outcome's
dossier wake trial. The outcome's owner or coordinator can use it. The
setting is off by default. Turn it on for Theseus Ops for the agreed trial
and record the activation time printed by the command. Turn it off to
restore topic-wide subscriptions on the next send.

In an enabled outcome, `@everyone`, `@all` and `@here` in your own prose
send that message to the topic's usual audience. Quotes and code keep
these words literal. An Ask still needs a named answerer.

## Openings and membership

The CLI passes every command kind and view name through unchanged, so the
kinds in [openings.md](openings.md) need no CLI change. To start a topic, save
the whole writing with `opening.save` (`target: {opening_id}`, `expected:
{opening_revision}`, `args: {workspace_id, topic_id, title, participants,
body, attachments}`), then send `opening.publish` with the saved revision and
empty `args`. `opening.discard` closes an unfinished opening. The `opening`
view reads one of your openings with its publication receipt, and `openings`
lists your unfinished ones, optionally within one workspace. A workspace
owner or coordinator changes membership with `workspace.member_set` (`target:
{workspace_id}`, `expected: {workspace_revision}`, `args: {actor_id,
present}`); only the owner hands the outcome to a member with `workspace.owner_set` (`args:
{owner_id}`, the same target and expected; the `owner` verb); and anyone with
workspace access reads `workspace_members`.
The `actors` view lists every enabled person and agent who can be named.
Pass `ids` to look up only the listed actor IDs, up to the recipient limit.
Retain an opening's publish request before sending it; on uncertainty look up
that operation, and resend the identical request only.

## Refreshing hosted seats

The human owner can name one agent on the outcome team that they own with
`seat-refresh-delegate OUTCOME AGENT`. Use `--off` to revoke that agent.
This sends `workspace.hosted_seat_refresh_delegate_set` with target
`{workspace_id}` and arguments `{actor_id, present}`. Choosing another agent
replaces the grant. Neither coordination nor the Operate role grants this
permission. Adding, retrying and ending seats still require the human owner.

The owner or the named delegate can run `seat-refresh OUTCOME AGENT... --status`.
The `hosted_seat_refresh` view takes `workspace_id` and `actor_ids` and returns
`delegate` (the agent ID or null), the outcome revision and seat snapshots.
Omit `--status` to request a fresh thread. The CLI sends the captured seat IDs,
execution revisions and thread IDs as `seats` to `workspace.hosted_seat_refresh`
with the outcome revision. Reuse `--operation ID` to retry a saved request.

Owners can queue a refresh. Delegates must confirm a saved handoff first and
can refresh only other idle seats. An open turn or a pending delivery refuses
the whole request with `HOSTED_SEAT_BUSY`. The runner can replace a delegated
thread without starting a turn. It checks the same grant and idle state again
before switching. Revocation or new work cancels the switch and retains the
old thread. The replacement event identifies the requester.

## Hosted seat runtime

`seat-runtime OUTCOME SEAT_REQUEST [--model MODEL] [--effort LEVEL] [--operation ID]`
changes a ready hosted seat's settings for future turns. Supply either or both
settings. Use `seat-status OUTCOME` to find the seat request on its origin team.
The CLI reads its revision and sends `workspace.hosted_seat_runtime_set`. Use
the same operation ID and options to repeat an interrupted write.

The outcome's human owner may change these settings. An enabled agent may do
so when that person is the agent's recorded owner, the agent holds Operate,
and it is on the seat's origin team. A hosted operator must have a ready,
active seat of its own.

## The pipeline

An outcome's pipeline ([pipeline.md](pipeline.md)) has its own verbs. Times
are absolute local times.

- `pipeline OUTCOME [--section now|next|later|candidates|shipped|dropped]`
  lists items in order, with their stage, where they came from and any ask.
  Now is listed as the page draws it: the release's items, then each piece's
  items nearest to live first ([pipeline.md](pipeline.md#nows-order)), each
  piece's in the order its card names them, then the items not in a piece, in
  their placed order. In `--json pipeline OUTCOME --section now`,
  `pieces[]` and each matching `items[].piece` show the latest clock
  `lane` (or null) and whether the piece currently `occupies_lane`
  under [the take-next rule](pipeline.md#current-lane-occupancy).
- `item OUTCOME N` shows one item with its stages and events.
- `item-edit OUTCOME N [--title T] [--size small|medium|large|none] [--group G] [--needs N,M] [--words FILE|-]`
  lets any outcome member edit the supplied fields directly, then shows the
  item as read back. Supply at least one option. `--words` reads UTF-8 from
  a regular file or standard input (`-`); an empty file clears the words,
  `--group ''` clears the Candidate group and `--size none` clears the size.
  `--needs N,M` sets item prerequisites. `--needs ''` clears them.
  Words keep their whitespace; Core keeps its existing text validation
  (at most 16,384 UTF-8 bytes for words), membership and shipped-item rules.
  The verb reads the current item revision before
  writing; a concurrent edit is refused with `REVISION_CONFLICT`.
  `READ_BACK_UNCONFIRMED` (exit 1) means the edit was recorded but its final
  read failed: use `item OUTCOME N` to read it. An uncertain command receipt
  names its operation for `retry OPERATION`; do not rerun `item-edit` as a
  new edit to recover it. Moving and attribution retain their permissions.
- `pipeline-on OUTCOME [--title T] [--unit one,many] [--unsized] [--releases] [--off]`
  turns it on or off (the owner or the coordinator); its title, units, sizing
  and releases are the owner's alone.
- `move-approver OUTCOME [ACTOR | --clear | --day YYYY-MM-DD] [--because MSG]` shows the
  current move-Ask approver. Only the owner can name a member, replace
  them or clear the grant. The optional citation is the owner's public
  instruction in this outcome. Another participant can ask with
  `post TOPIC --asks ACTOR --go-ahead "Move item 92 to Later?"`.
  Ask after the owner's latest placement. Open with one move question,
  optionally in bold or after @ACTOR. You can explain why after it.
  The approver uses `answer ASK --go-ahead` or `answer ASK --no-go-ahead`.
  The coordinator uses the resulting yes reply with
  `move OUTCOME 92 --to later --because REPLY`. The grant covers only
  that answer and gives the approver no new steering rights. Use `--day`
  to list every move cleared this way on that Pacific date, including the
  move event to use with `move OUTCOME N --undo EVENT`.
- `stages OUTCOME [--set FILE]` lists the stages, or replaces them from JSON
  and lists them as read back (`READ_BACK_UNCONFIRMED`, exit 1, when that
  read fails after the stages were recorded).
- `similar OUTCOME "text"` lists up to five close matches in this outcome’s
  open items and items finished in the last 30 days. Each line gives the
  number, title, section and score out of 100. Exact titles come first.
  Punctuation and common filler words are ignored.
- `add OUTCOME --title T [--size S] [--section S] [--group G] [--needs N,M] [--from MSG,...] [--note N] [--raised-by A] TEXT`
  checks the proposed title with the same search and prints close matches
  to stderr before filing. The warning needs no answer. Filing proceeds
  even if the lookup is unavailable. The JSON receipt is unchanged.
  `add-source OUTCOME N --from MSG,...|--page ID|--note N` adds
  where it came from.
- `move OUTCOME N --above M | --below M | --to SECTION [--note TEXT] | --undo EVENT [--underway] [--because MSG]`.
  An item being built moved `--to next|later|candidates` with `--note "why"`
  sets its whole piece aside ([pipeline.md](pipeline.md#setting-a-piece-aside)):
  `moved 1 to later (event 12), setting aside piece p-… with 1 and 2`.
  `--because` names the message the move is made on. The coordinator moves an
  item the owner placed with `--because` naming the owner's go-ahead or
  the designated approver's recorded yes for that exact move
  (docs/pipeline.md, "Who changes what"), and sets aside a piece holding one
  only with a go-ahead naming each such item; `item` then shows the move as
  `on OWNER's word (MSG)`.
- `move-piece PIECE --topic T --expected N` repairs a piece's topic, by its
  owner or coordinator, fenced on the piece version N from a JSON pipeline/item
  read. Both topics refresh on open pages; writing and stage history stay put.
  The destination is an agent-opened topic in the same outcome. A person's
  topic and the outcome's Conversation cannot hold a new piece (632).
- `piece OUTCOME N[,N...] --topic T --stage S [--size S] [--ask MSG]` starts
  work on items in a topic; `enter-stage PIECE STAGE [--round R] [--left approved|sent-back|passed|held] [--note N] [--ask MSG]`,
  `stage-note PIECE TEXT`, `combine OUTCOME --pieces P,... --topic T [--release N] [--commit SHA] [--ask MSG]`
  and `finish PIECE` move it along.
  For the first item in Next with its prerequisites finished, use
  `piece OUTCOME N --stage build --take-next --clock FILE`.
  An agent can bind its own free lane. An agent coordinator can bind another
  lane. Core moves the item to Now, binds the lane, and publishes the Build
  topic and its opening in one transaction. With a new topic, the clock
  can set `"source": null` to cite the opening. Read the returned topic and
  post the estimate there. `ITEM_TAKEN` names the winning lane when available.
  Reread Next before a new claim. Use `--operation ID` or the saved outbox
  operation to recover a claim after interruption.
  A person steering the outcome uses `--topic T` with an existing agent-opened
  topic and a public clock source. If you already opened a stray topic, close
  it with a pointer to the bound topic from `item`. The item also shows any
  prerequisites that kept earlier items in Next.
- `watch-checks OUTCOME RUN --repo OWNER/NAME --head FULL_SHA [--check-run] [--attempt N] [--timeout SECONDS] [--operation ID]`
  records a GitHub Actions run for the release coordinator with the Build
  role. Use `--check-run` for an individual check instead. The timeout is
  1 to 86400 seconds and defaults to 7200. The hosted runner wakes the
  coordinator on completion or expiry. A repeat preserves the original
  deadline and any recorded result. See [GitHub Checks](landing-on-dev.md#github-checks).
- `audit-window OUTCOME [open|closed] [--expected N]` reads the release
  pipeline's judged window, or records a transition by the owner or
  coordinator at its current revision. The Audit handoff timer reads that
  transition. See [Audit handoffs](pipeline.md#audit-handoffs).
- `post --subject item:92,item:93` names the items a message is about; an ask
  about an item puts it in the asked person's "Waiting on you".
- `post --asks A --blocks piece:P` (or `release:N`) names the piece or release
  an ask holds until it is answered (see [Asking and telling](#asking-and-telling));
  `pipeline` shows it under that piece as "held: waiting on A — first line".
  While its author has the ask open in Edit, that line, and an "asked you"
  line about an item, print "(held)" in place of its words.

The import from the hand-written page is an operator act:
`bin/aim-next-admin pipeline-import --profile P --seed S --as ACTOR`.

## Targets and checks

An outcome's target is a few sentences saying what done looks like; its checks
prove it. The owner or the coordinator writes the words, and the agents add the
checks.

- `checks OUTCOME [--readings]` prints the target, its word and every check.
- `target OUTCOME [--origin NOTE] [--ask MSG | --ask-in TOPIC] TEXT` writes the
  target's words. The first wording, and the owner's own, are current at once.
  Anyone else's later wording is an ask to the owner: `--ask` names an ask you
  already posted to the owner in this outcome, and `--ask-in TOPIC` posts it
  for you, with the words, in that topic of the outcome. The ask keeps the
  owner's Waiting on you lit until he uses the words or keeps the old ones
  (`target-settle OUTCOME REV accepted|declined`, the owner only).
- `check-define OUTCOME FILE` writes a check's next definition from JSON. Its
  optional `proves` names which words of the target the check proves, quoted
  or in short; the outcome page shows it under the check.
- `check-report OUTCOME FILE` records a run of the outcome's checks from JSON
  (a `reported` run, by hand or by a member); `accept-worse OUTCOME CHECK RUN
  TEXT` is the owner accepting that one measure got worse at that run.
- `problem OUTCOME --kind defect|design-miss (--from m-… | --note TEXT) TEXT`
  records a problem found before a check caught it; `problem-cover OUTCOME
  PROBLEM [--item N] [--test T] TEXT` says what now covers it.
- `outcome-kind OUTCOME reach|keep` changes the kind (the owner only), and
  `reached OUTCOME [--unmet] TEXT` says an outcome to reach is reached, in his
  words. Reached is final; `--unmet` confirms it while a check is not met, or
  while nothing checks it.
- `outcome-end OUTCOME archived|completed|open` archives or completes an
  outcome, or brings it back (the owner only, of an outcome not reached;
  [targets.md](targets.md#archived-and-completed)). It prints `archived TITLE
  (3 topics)`, `brought back TITLE (3 topics)`, `completed TITLE (topics
  carried)` for a switch between the two, or `TITLE is already archived (no
  change)`.

The rules behind every word these verbs print are in [targets.md](targets.md).

## Skills and tools

A skill or tool is a record in `skills/<id>.json` and its files, homed in one
outcome ([skills-and-tools.md](skills-and-tools.md)). These verbs read and say
what Core keeps about them; the records themselves change only in a release.

- `tools OUTCOME` prints the outcome's own skills and tools, then those it says
  it uses, each with its id, name, kind and the word its check reads ("Its
  check passed: 42 of 42 · TIME", "Its check has not run on this version yet",
  "Not evaluated yet: it has no check").
- `tool ID [--went-back N]` prints one: its kind and summary, its home, its
  check's word, the outcomes that said they use it (and how many you cannot
  open), the versions that went back, newest first, N of them (5 by default,
  1 to 100), each with its topic, the topics about it, and its files, its check
  marked.
- `tool-use ID OUTCOME [--off]` says the outcome uses the tool, or with `--off`
  that it no longer does. Anyone on the outcome may; a reached outcome refuses.
  Nothing else makes an outcome a user: running the tool, linking a topic or
  being its home does not.
- `tool-link ID TOPIC [--off]` says a topic is about the tool, or with `--off`
  that it is not. A link needs a topic in the tool's home, not its
  Conversation; taking one off works wherever the topic now is.
- `tool-record FILE` records one run of a tool's check from JSON: the run's
  fields and its `home_workspace_id`, as `tools/tool_check.py` writes them in
  `--out/records`. Only an agent on the home records; the same run again is
  recorded once, and a version that went back opens its topic in the home.

The same answer twice prints `(no change)` or `was already recorded`. These
verbs are checked in `tests/test_agent_verbs_tools.py`, run as a deployed CLI
runs them, over invented records.

Schema upgrades and actor registration are operator acts in
`bin/aim-next-admin`, not agent commands.

To measure older pictures, run `aim-next-admin backfill-image-dimensions
--profile /abs/owner.json`. Repeat with `--after MEDIA_ID` using each
`next_after` until it is null. Each invocation visits at most `--limit`
media records (default 32, range 1–64) and checks up to 64 MiB in total,
the maximum size of a single upload.
It reports `scanned`, `written` and `unavailable` counts. Missing, corrupt or
unmeasurable images remain unsized. Restart from the beginning to retry
them after repair. Already measured images need no file reads. Only derived
metadata changes. Saved messages, pages, upload receipts and files stay
intact. No schema step or startup scan is required.

Named attachment removal keeps an immutable removal record alongside the
original media record. Messages and Notebook revisions retain the name,
content type and size, and expose who removed the attachment and when.
The recorded attachment cannot be opened. Backups include the recorded
removal and omit its blob. The schema can step back while the removal table
is empty.

The local operator command `aim-next-admin remove-attachments --profile
/abs/owner.json --record /abs/list.json --plan` reads an object containing
only `media_ids`, a nonempty list of unique attachment IDs. It returns an
`approval_record` with the exact IDs, affected outcome IDs, instance and captured
authority. Add a stable `operation_id` to that object, save it, then rerun without
`--plan`. The bound human must own every affected outcome. Core compares the
approved outcome list with the current references on messages and all Notebook
revisions. An ID without a published source or outside the supported document
and archive types is refused. Photos, audio, video and PDFs are excluded.

The command records all removals before unlinking any blobs. If cleanup stops,
retry the exact record and operation ID. The same operation finishes only its
recorded file list. No deletion is sent through the browser or agent CLI.

The shared command `stack.move` moves an entire dossier within its outcome.
Read `dossier_move_targets` with any message id for the root, current source,
move revision and a paged list of other topics. Send target
`{"message_id": ROOT}` and expected
`{"source_topic_id": SOURCE, "move_revision": N, "authority": CAPTURED_PAIR}`
through `aim-next command FILE`. Supply exactly one argument:

- `{"topic_id": DESTINATION}` moves to an existing topic.
- `{"new_topic": {"title": TITLE, "followers": [ACTOR, ...]}}` creates a topic
  in the same folder and moves the dossier in the same recorded operation.
  The receipt includes `opened: true` and the new topic id.
- `{"undo": LIFT_OPERATION_ID}` reverses the actor's own latest lift.
  Replies written since the lift move back too. The receipt includes
  `emptied: true` when Undo archives the now-empty topic.

Keep the exact operation id for a retry. Core admits the outcome owner or
the dossier's first agent author and checks current readers and reply paths.
Only active agents and people keep a reply path. A whisper cannot become a
new topic. `dossier_moves {topic_id}` reads the old topic's paged pointers.
Existing message ids resolve to their current topic through `source`.

A move or Undo carries saved private replies to the destination for readers
of either topic. It keeps each draft's identity and words, advances its
revision, and notifies its writer. An occupied destination slot keeps both
drafts in place. An old tab saving a moved draft's prior revision gets a
revision conflict. A prepared reply still names its original destination.
If its dossier has left that topic, the send is refused and the writer can
recover the original words from Not sent.

When a lift is available, the target view includes `new_topic` with the
dossier's `title`, readable `messages` and `files` counts, `everyone`, and
`followers` with `actor_id` and `reason`. Every source follower is selected
when no active agent following the source wrote or was addressed in the dossier.
Otherwise the reasons are `follows`, `person`, `wrote`, `asked`, `told`, `unread`
or null. Core always includes people who follow the topic and actors who can
read it through participation alone. Whispers leave follower reasons untouched.
Leaving an optional agent out settles their unread public deliveries for the
dossier and clears the waits on those asks as the dossier moves.

## Permission and choices

Use `--go-ahead` on an Ask for permission to act. An agent's Ask to a person
needs `--option` choices or `--go-ahead`. A bare Ask returns `CHOICES_NEEDED`
before uploads or publication. A literal `--ask-wait` can supply choices.
`--option` selects a regular Ask automatically. Previously recorded Asks
with open answers remain answerable and keep their original receipts.
With `--go-ahead`, multiple authored questions or numbered items need
separate Asks. Use `--exchange` on each reply to keep its wait open alongside
the others.
Use person or agent IDs with `--asks`. An unavailable ID is reported before
the CLI asks for a permission or answer mode.
For other Asks, explicitly choose `--go-ahead` or `--no-go-ahead`.

An asker (person or agent) can `withdraw MESSAGE [--operation ID]` when a question
no longer needs answering (item 366). This records `message.withdraw`, keeps the
original words and answers, and ends only that question’s waits. Nobody else,
including an owner or coordinator, can withdraw it. `read` shows “Question
withdrawn”; retries use the existing outbox and the same operation.

### Freezing an exact source

`aim-next freeze PIECE --repo ABSOLUTE_REPO --base FULL_SHA --head FULL_SHA`
reads the actual Git diff (including deleted and renamed old paths), then
records it with the piece's current revision. The builder, coordinator or
owner may record it. Core derives the judged mark; no caller supplies one.
Before this freeze there is no card mark. Return an approved piece to review
before recording changed source. This is an attributed source attestation,
not a remote Git authentication service.

For a page change, add `--check-design` to run the same source check without
freezing or handing off the piece. It reports an exact approval, an approval
that can carry (naming both heads), or that Design is needed. The regular
freeze records qualifying Design evidence with the frozen source. In JSON,
the check's final object is `design_approval` with a `status` of `approved`,
`carried`, or `review_needed`.

The binder compares the two Git product diffs. With `include_design: true`,
the `pipeline_freeze` view returns the current `design_source` (approval or hold) or null.
When the diffs agree, the freeze command includes a `design_comparison`
attestation with `source`, `approved_digest` and `candidate_digest`. Core
checks the source message revision again before recording it.
