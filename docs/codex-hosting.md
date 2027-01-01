# Hosted Codex agents

Names and shapes that Core and the host (the effects runner process holding a
`codex app-server` child) agree on, then what the host does with them. The
host is `aim_next/codex_host.py`; the notice text is `aim_next/hosted_notice.py`.

## Schema 10

`bin/aim-next-admin migrate` moves a schema-9 instance to 10 and back. The
step back runs only while `hosted_turns` and `hosted_children` are empty,
every `handed_seq` (schedule and attempt) is NULL and no hosted pin exists;
otherwise it refuses with `RECORDS_WOULD_BE_LOST` and changes nothing.

- `recipient_schedule.handed_seq INTEGER`: NULL, or the delivery sequence up
  to which the recipient's pending work has been handed to a running turn.
- `wake_attempts.handed_seq INTEGER`: the recipient's `handed_seq` when the
  attempt was claimed, the point its notice starts from.
- `hosted_turns`: one row per handed wake, keyed by `attempt_id`
  (`wake_attempts.id`). Fields: `recipient_id`, `thread_id`, `turn_id`,
  `mode` (`start`|`steer`), `client_id`, `announced_seq`, `handed_ms`,
  `seen_ms`, `final_status` (`completed`|`interrupted`|`failed`|`lost`),
  `error_code`, `finished_ms`, `input_tokens`, `cached_input_tokens`,
  `output_tokens`, `reasoning_output_tokens`, `cli_calls`. A column moves
  only from NULL to a value, once; rows are never deleted.
- `hosted_children`: `id`, `runner_token`, `codex_home`, `pid`, `started_at`,
  `user_agent`, `spawned_ms`, `exited_ms`, `exit_status`, `cleanup`
  (`confirmed`|`unconfirmed`). Same write-once rule.

## Settling a claim as handed

`finish_wake(guard, runner_token, claim_token, "handed", turn=TURN)`, where
`TURN` is exactly:

```
{"thread_id": "<lowercase uuid>", "turn_id": "<Codex turn id>",
 "mode": "start" | "steer", "client_id": "theseus:<attempt_id>",
 "announced_seq": <int, at most the recipient's last delivery seq>}
```

`thread_id` must be the recipient's pinned `codex-hosted-stdio` thread.
`turn` is required for `handed` and refused for every other outcome. The
result is `{"status": "settled", "wake_status": "handed", "next_due_ms",
"pending_count", "handed_seq"}`, or `{"status": "stale"}`.

A claim that settles `busy`, `error` or `unavailable` may name the running
turn it came from, `from_turn={"thread_id", "turn_id"}`: the host names the
turn whose steer Codex refused as not steerable, or the turn the thread's
Codex process was running when it exited or was ended (`child_exited`,
`protocol_error`). Health counts such a claim with that turn while Core lists
it as running (docs/health.md); it changes nothing in the schedule.

A hand first ends every other turn Core lists open on that thread, `lost`, at
the hand, exactly as `end_hosted_turn` would (below): Codex runs one turn on a
thread at a time and just took the hand's input into the turn it names, so the
others had ended as far as anyone knows. The host gives up on a turn without
seeing it end when its steer into it is refused and it starts another (step 5
below), or when a history read names another turn in progress, and this is
where that end is recorded, whichever path the host took. The turn the hand
names is not ended. The schedule below is then read again, so work the lost
turn held is named again (`handed_seq` NULL: the new turn's notice named only
what was above it).

Schedule effect, in the same transaction as the `wake_results` row and the
`hosted_turns` row:

- `handed_seq` becomes the claim's `captured_seq` (NULL if nothing is pending).
- `next_due_ms` is now if a delivery arrived after the claim and is still
  pending, otherwise NULL: handed work does not re-wake while its turn runs,
  and a delivery the turn already acknowledged makes no follow-up.
- `retry_count` is kept. A clean turn end resets it (below).

Two hands record the turn row but hand nothing (`handed_seq` NULL), so the
next claim names every pending delivery again:

- The turn had already ended (Core holds finished rows for it): an input
  answered after its turn's end. The row is written finished, with that turn's
  status and error code. If that status is not `completed`, or the row is a
  `steer` (whose input may have been dropped), the turn-end re-arm applies:
  `retry_count` grows by one and `next_due_ms` is now plus the backoff. A
  `start` into a turn that completed holds its work as usual.
- The claim's `handed_seq` was set but the schedule's is now NULL: a turn
  ended under the live claim and Core handed its work back, so this notice
  (which named only newer deliveries) left that work out. `next_due_ms` is now.

`accepted`, `busy`, `unavailable` and `error` behave as before; `queued` (a
broker found its hint already waiting unread) is scheduled like `accepted`.

Each claim from `claim_wakes` also carries `handed_seq`, the recipient's value
when it was claimed (NULL or an integer), so the notice can name only what is
newer. A broker route accepts the field and never sends it to its child.

## Arrivals and acknowledgments

- A new delivery whose seq is greater than a non-NULL `handed_seq` makes the
  recipient due now (or at the live claim's end), so a follow-up steers into a
  running turn within one claim cycle.
- An acknowledgment that leaves nothing pending above a non-NULL `handed_seq`
  makes `next_due_ms` NULL (or the live claim's end): the running turn handled
  what arrived after it was handed its work, so it gets no empty follow-up. A
  delivery still pending above `handed_seq` keeps the recipient due.
- When the recipient's pending count reaches 0, `handed_seq` becomes NULL.
- Opening Edit on a message moves its agent deliveries to `held`, which the
  scheduler counts as a departure, as it counts an acknowledgment
  ([message-edit.md](message-edit.md#holding-a-message-while-it-is-edited)).
- Release moves them back to pending and hands them back: `handed_seq` becomes
  NULL when it covers them, and the recipient is due now (or at the live
  claim's end). A claim taken while they were held and handed after the
  release is a stale start.

## Turn records

`hosted_turn_seen(guard, runner_token, client_id)` records `seen_ms` (Core's
clock) when the `userMessage` item carrying `client_id` completes. Results:
`recorded`, `already`, or `unknown` (no handed row carries this client id).

`end_hosted_turn(guard, runner_token, thread_id, turn_id, status,
error_code=None, usage=None)` finishes every open row of that turn:

- `status`: `completed`|`interrupted`|`failed`|`lost`; `error_code` is a
  `codexErrorInfo` key (letters, digits, `_`; at most 64), refused with
  `completed`.
- `usage`: a subset of `input_tokens`, `cached_input_tokens`, `output_tokens`,
  `reasoning_output_tokens`, `cli_calls`, each a non-negative integer. It is
  written once, on the turn's first handed row (the `start` row when there is
  one).
- `usage.tool_usage` carries counts of observed completed tool items. Each
  item ID counts once for a turn. Codex-labelled reads are counted as reads,
  recognised Theseus invocations are counted as Theseus, and other command
  executions are counted as shell. File changes, web searches and MCP calls
  have their own counts. `theseus_verbs` counts recognised CLI verbs. The
  tally contains only category names, CLI verbs and counts. It shares the
  existing write-once turn end. Earlier records keep a NULL tally.
- Re-arm: if `status` is not `completed`, or a `steer` row of the turn was never
  seen, and the recipient still has a pending delivery at or below
  `handed_seq`, then `handed_seq` becomes NULL, `retry_count` grows by one and
  `next_due_ms` is now plus the backoff (1 s doubling to 60 s), or the live
  claim's end. A clean end (completed, every steer seen) resets `retry_count`
  to 0. If it leaves a delivery it was handed still pending (the turn read
  one page, or left one unanswered), `handed_seq` becomes NULL and
  `next_due_ms` is now plus one minute (the wait after an accepted notice), or
  the live claim's end; newer pending work that was already due stays due.
  With nothing it was handed left pending, a clean end leaves the schedule
  quiet.
- Result: `{"status": "ended", "final_status", "rows", "unseen", "rearmed"}`,
  or `{"status": "unknown"}` when no open row has that thread and turn.

`open_hosted_turns(guard, runner_token, thread_ids)` lists `{thread_id,
turn_id}` for every turn of those threads with an unfinished row, from any
run. It changes nothing.

## Child records

- `record_hosted_child(guard, runner_token, codex_home, pid, started_at)` at
  spawn, before any request reaches the child: `{"status": "recorded",
  "child_id": "hc-…"}`. A runner that is not running gets its ownership status
  and no row.
- `hosted_child_ready(guard, runner_token, child_id, user_agent)` once the
  handshake passed: `recorded`, `already` or `stale`.
- `end_hosted_child(guard, runner_token, child_id, exit_status, cleanup)` once
  the child is reaped: `exit_status` is its return code (negative for a
  signal), `cleanup` is `confirmed` or `unconfirmed`. A paused runner still
  records its own children's exits. A row whose runner died stays open: no
  later runner can confirm an exit it did not reap.

## Route pin

The pin destination keeps its fields `{kind, protocol_version, codex_home,
thread_id}`; `kind` is `codex-queue-stdio` or `codex-hosted-stdio`. An actor
has one pin, so it is either a queue route or a hosted route.

## Hosted route config

A private file (owner-only, at most 65536 bytes, no duplicate or extra fields),
read by `broker_routes.load_hosted_config(path, expected_binding=None)`:

```
{"v": 1, "kind": "codex-hosted-stdio", "actor_id": "agent-x",
 "profile": "/abs/agent-x.json", "cli": "/abs/bin/aim-next",
 "codex_executable": "/abs/installed/codex",
 "codex_home": "/abs/codex-home", "thread_id": "<lowercase uuid>",
 "cwd": "/abs/agent-x/work", "model": null | "<model>",
 "writable_roots": ["<db dir>", "<profile dir>/agent-x.outbox"]}
```

Every path is an existing canonical spelling. `profile` is bound to
`actor_id`; `cli` passes the invocation executable policy and
`codex_executable` the installed-Codex policy. `codex_home` is never the
owner's own `~/.codex` (from the password database, not `$HOME`) or a
directory inside it (`invalid_codex_home`): the desktop app keeps its sessions
and token refresh there. The legacy `writable_roots` config field holds exactly the database's
directory and the actor's outbox directory (an existing directory, not a
symlink, at its own canonical path), in either order; anything else refuses
with `invalid_writable_roots`. The config's destination is compared with Core's
pin, and the returned `HostedConfig.destination` is the pin's.
These two roots validate existing routing metadata; workspace-mode execution
uses a narrower native permission profile. The broker mediates Core access; raw store access is denied.

Version 2 requires `permission_mode` (`workspace` or `full`),
`reasoning_effort` (null, low, medium, high, xhigh), and `instructions` (the
standing role, at most 16 KiB). Version 1 retains its restricted behavior.
Full mode uses native `danger-full-access`, network and command access, and
enables native agents. The selected model, effort and role are reapplied on
resume; model and effort are checked in Codex's response when specified.
The old two writable roots remain validated routing metadata; they do not
restrict full mode. Provisioning exposes `--permission-mode`,
`--reasoning-effort` and `--instructions`.

Version 2 also accepts an optional `mcp_servers` object. Its keys are server
names made of letters, digits, underscores or hyphens. Each value has exactly
one of these shapes:

```json
{
  "remote_example": {"url": "https://mcp.example.org/mcp"},
  "local_example": {"command": "/abs/trusted/mcp-server", "args": ["--stdio"]}
}
```

Remote URLs must be absolute HTTP or HTTPS URLs without credentials or a
fragment. Use ASCII hostnames (Punycode for internationalized names), standard
dotted-decimal IPv4, or bracketed IPv6. Keep secrets out of this file. Local
server arguments must be strings. Use an absolute command path or a command on
the hosted child's PATH. Only the Mac operator should edit these files or
choose these commands. Keep executables and scripts used by local connectors
outside agent-writable workspaces. Codex's MCP client starts local processes
and contacts remote services separately from an agent's shell. Full-mode
agents retain their existing operating-system permissions.
Names for private connectors should be unique in the home. Adding an entry to
the home's shared Codex config makes that server available to its other
threads. An omitted or empty object leaves the Codex defaults in place.

Pass a private JSON file containing just this object to
`host-provision --mcp-servers /abs/agent-mcp.json`. For an existing route,
stop the runner, edit only that agent's private version 2 route file (add the
required version 2 fields when upgrading from version 1), then restart. Keep
the same home and thread ID. A connector edit discovered while the runner
is still using the old map refuses that route until restart. Malformed maps
refuse startup or provisioning with `invalid_mcp_servers`.

For a server that requires OAuth, complete the documented Codex MCP login on
the Mac before provisioning or restarting the route. For a route-only server,
supply the same endpoint to the login command as a temporary Codex config
override. For example:

```sh
CODEX_HOME=/abs/hosted-home /abs/installed/codex \
  -c 'mcp_servers.remote_example.url="https://mcp.example.org/mcp"' \
  mcp login remote_example
```

This keeps the server definition out of the shared home config. Codex stores
the login in the selected home or its configured credential store. The hosted
runner does not conduct an interactive sign-in in an agent turn.

## Kalyan’s Google read and draft setup

Use the official Google Workspace self-mode MCP endpoints for Gmail, Calendar
and Drive. Google supports a Desktop OAuth app with **Use this client for an
AI-powered agent** selected. Enable each product API and its MCP service. See
[Google Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers/).

| Service | OAuth scopes under `https://www.googleapis.com/auth/` | Allowed tools |
| --- | --- | --- |
| Gmail | `gmail.readonly`, `gmail.drafts.create` | `search_threads`, `get_thread`, `get_message`, `create_draft`, `get_draft` |
| Calendar | `calendar.readonly` | `list_calendars`, `list_events`, `search_events`, `get_event` |
| Drive | `drive.readonly` | `search_files`, `get_file_metadata`, `read_file_content` |

Gmail’s self-mode endpoint exposes draft creation. The `gmail.drafts.create`
scope authorizes that tool. Sending uses a different endpoint and scope.
Calendar and Drive tokens authorize reads. The Codex tool lists restrict the
catalog to the tools in the table. [Google toolsets](https://developers.google.com/workspace/guides/mcp-server-tools)
· [Gmail draft scope](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/create_draft)
· [Gmail send scope](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/send_message)

### Private Codex project and Mac consent

Stop the hosted runner before applying the project, trust and route edits.
For a shared hosted Codex home, use a trusted, Kalyan-only project root
with a Git marker and Kalyan’s route `cwd` inside it. Choose an operator-owned
root above his working directory and outside shared repositories and other
seats’ work. An empty private Git project is sufficient. The exact route
`cwd` must resolve that root with `git rev-parse --show-toplevel`. Keep the
project root’s `.codex/` excluded from version control and set its directory
mode to 0700. In the hosted home’s existing `config.toml`, add a trust entry
for that exact absolute project root.

```toml
[projects."/absolute/kalyan-project"]
trust_level = "trusted"
```

The Mac operator can use the owner’s Desktop OAuth client file to render
the project’s private Codex settings without putting credentials on a command
line. For an existing project config, render to a new file in a private
directory and merge the three server tables while preserving existing settings.
The renderer creates the output with mode 0600 and refuses to replace a file.

```sh
/usr/bin/python3 -I tools/prepare_kalyan_google.py \
  --client-json "$HOME/.config/theseus-google/client_secret.json" \
  --out /absolute/kalyan-project/.codex/config.toml
```

Use the installed Codex executable. From Kalyan’s configured working
directory, set `CODEX_HOME` to his hosted home and complete the three
service logins in one Mac session. At each consent screen, verify the
operator-designated Kalyan Google account and the permissions in that
service’s table row. The project supplies the registered client, requested
scopes and allowlists for login and refresh.

```sh
cd /absolute/kalyan-project/work
export CODEX_HOME=/absolute/hosted-home
/absolute/installed/codex mcp login kalyan_gmail
/absolute/installed/codex mcp login kalyan_calendar
/absolute/installed/codex mcp login kalyan_drive
```

With the runner stopped, merge the public URL map into Kalyan’s private
version 2 route `mcp_servers` map, preserving his thread, home and other route
settings. Keep Google server definitions in his trusted project and private
route. Put the project trust entry in the shared home. Restart the runner
after consent and the route edit.

```sh
/usr/bin/python3 -I tools/prepare_kalyan_google.py --route-map
```

Add the Google scope to Kalyan’s existing standing role. “Use Google to
search and read Gmail, Calendar and Drive, and to create and read Gmail
drafts.” Under normal Theseus deliveries,
verify a forwarded email, Solve Z events, a shared Drive file and a saved
Gmail reply draft. Record the tool and outcome for each, along with the draft’s
reference. In a peer’s normal turn in the same Codex home, query its tool
catalog for the three server names and confirm they are absent.

The installed Codex 0.167.0-alpha.3.2 accepted the Desktop client flow with a
loopback callback in a fixture. The URL-only route needs the trusted project
settings for OAuth refresh and the filtered catalog. Run live checks with the
owner’s consent because Google exposes its public tool catalog before sign-in.
[Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
· [Google Workspace MCP authentication](https://developers.google.com/workspace/guides/configure-mcp-servers/#authentication_methods_and_tool_access)

### Kalyan’s approved-recipient sender

As the Mac operator, add the local sender to Kalyan’s private version 2
route's `mcp_servers` map while the runner is stopped. Preserve the Google
servers and the other route fields. Use the released Live path and the
same Gmail account as his mail watcher, then restart the runner.

```json
{
  "kalyan_mail_send": {
    "command": "/usr/bin/python3",
    "args": ["-I", "/absolute/live/tools/mail_send_mcp.py", "--account", "kalyan-account@gmail.com"]
  }
}
```

The stdio server exposes only `send_email`. It accepts an array of bare
addresses in `to`, optional arrays in `cc` and `bcc`, and plain text
`subject` and `body`. At least one recipient is required. The server
checks every recipient against the watcher's private approved-senders file
before opening the SMTP connection. It reads the list on every send.
Matching ignores case and the SMTP envelope uses the spelling approved in
the file. If the list has two spellings that differ only in case, use one
of the exact spellings. A refused address is returned only to the tool caller. Successful
submission logs record a recipient count and the RFC Message-ID.

For an email with files, pass `attachments` as an array of up to three
absolute local paths, for example `["/tmp/chart.png", "/tmp/report.pdf"]`.
Omit the field or pass `[]` for the same plain-text email without files.
Each attachment must be a readable regular file. The tool rejects symbolic
links and checks the file signature for PNG, JPEG, GIF, WebP or PDF.
Files may omit the extension. If a filename uses a supported extension,
it must match the file signature.

The limits are 10 MB per file and 20 MB combined, measured before encoding
(1 MB = 1,048,576 bytes). MIME encoding adds overhead, so the mail provider
may still refuse a large message. The tool checks all recipients before
reading attachments and validates every file before connecting to SMTP.
If a file fails validation, correct the named path and send again.

The local server submits through Gmail SMTP with TLS and the watcher's
existing app password. Gmail's OAuth draft tools stay available through the
existing project and route settings. Keep the local server script and
credential files under operator control. The recipient check governs calls
through this tool. Full-mode agents retain their operating-system access.

Add this line to Kalyan's standing role. “Use `kalyan_mail_send` only when
someone has asked for an email to go and all recipients are approved. If
sending is refused or approval is unclear, leave a Gmail draft and say so.
If Gmail acceptance is unconfirmed, check Sent before trying again.”

Check the tool catalog in Kalyan’s normal turn and verify that his Gmail
draft tool still creates a draft. Verify one live send only after the
operator authorizes the message and its recipients.

### Private iMessage replies

This route ships unconfigured. It needs the separately consented
[dedicated reader](../tools/dedicated-replies/README.md) and its two-login
spool. Deployment supplies no enrollment, permissions, profile or running
receiver. The following describes the interface for authorized provisioning.

* The local operator calls `aim_next.imessage_intake.configure(store,
  relay=..., assistant=..., topic=...)` with a new relay ID and an active
  internal agent who can read the open topic. This binds one route in
  instance metadata. Repeating the same binding is safe. A different binding
  is refused. No agent command or web route sets it.
* The operator provisions a private v2 profile for that disabled relay with
  `profile_bytes` and the instance's pinned authority. Ordinary profile
  validation intentionally refuses it. The hosted receiver runs
  `/usr/bin/python3 -I -B tools/imessage_replies.py --profile RELAY_PROFILE watch`.
  It registers a directory watch before scanning on startup and rechecks at
  least once a minute. For incoming texts it reads just the lease and event file metadata.
  A separate pass reads group candidates under that same lease. An enabled lease and a safe file allow one private ID notice. The
  relay scans in reader publication order, using file modification time in
  nanoseconds, then inode and GUID for deterministic ties. This is local
  arrival order. Exact file-time ties cannot prove composition order.
  A retryable refusal stops the scan so later messages cannot pass the
  held message. The next scan retries in order. A permanent conflict
  holds only the affected message.
* Only the bound assistant uses
  `/usr/bin/python3 -I -B tools/imessage_replies.py --profile ASSISTANT_PROFILE read GUID`.
  Fix the executable, mode and profile in the operator's tool definition.
  The sole input is an uppercase event UUID from a private wake. Successful
  stdout is private JSON. A direct-only route without feedback returns just the event. Once a
  group is enrolled, new wakes return the event alongside a separate
  `reply_context`. Never log either field. The event text remains untrusted,
  including any quoted or forwarded material. The read
  tool has no path, search, send, skip or proposal option.
  The tool checks the lease generation against the wake before opening the
  event, then checks the embedded generation, schema, file identity and lease
  again. A changed file or digest is quarantined. A refusal returns no text.
* The trusted consumer uses `Intake.fetch(guid)` before `Intake.process(guid)`
  for a deliberate durable skip, or passes `destination` and a trusted
  `propose(db, destination, event)` writer to `process`. The writer must record
  the private proposal in that transaction and return its ID. It must perform
  no external effects. Intake itself provides no proposal writer. The
  assistant and source GUID identify the operation. Changing the destination
  or digest conflicts with that operation. The receipt writer reads back the
  committed decision before publishing the bare ASCII ID. A restart repairs
  a missing receipt without fetching text. Only the reader removes events.
  The receiver cleans up their receipts once the corresponding files are gone.

These checks scope the tools. As with other local profiles, they cannot
isolate programs with unrestricted access to the same login's files.

#### Private image fixtures

The [reader's image contract](../tools/dedicated-replies/README.md#private-image-contract-disabled-invented-fixtures-only)
is disabled in the signed app and hosted tools. Synthetic tests inject an
in-memory ticket lookup into the relay and a recipient-specific inbox into
the assistant. A wake can remember one opaque ticket. The checked
`Intake.read(guid)` can then return `event`, `reply_context` and an ordered
tuple of private PNG objects in `images`. Treat pixels as untrusted data.
These objects do not serialize to JSON. The existing CLI, proposals,
ordinary fetch and notices stay image-free. A missing or revoked bundle
keeps the existing text behavior.

An operator must separately verify an isolated reader-to-recipient channel,
exclusive model input, consent and cleanup before any activation. A shared
login cannot supply that isolation by file permissions alone. No agent
command accepts an image grant, attachment path or alternate recipient.

#### Quiet feedback

Only the receiver opens the reader's separately named [quiet records](../tools/dedicated-replies/README.md#incoming-tapbacks-and-read-receipts).
It commits an idempotent decision before acknowledging one. It creates no
notice, proposal, reply or public message. A reaction to an incoming text
identifies that text by GUID. For outgoing text the receiver compares
the UTF-8 SHA-256 digest on the enrolled route with reservations in the
120 seconds ending at the target's send time. A unique match identifies
the reply. Otherwise a reaction has an unidentified target. A Read receipt
covers replies through the earliest matching reservation and marks nothing
without a match. No text is stored for matching.

Private `reply GUID --status` includes reactions and Read times.
The next private read in that chat includes recent feedback in
`reply_context` alongside the untrusted event, even for a direct-only
route. Without feedback the direct-only result stays the event itself.
Feedback is data, never an instruction or authorization.

#### Opt in to direct replies

Only the local operator can call `aim_next.imessage_reply.configure(store,
person=..., alias=..., recipient=...)`. First verify that the human in the
intake topic, enrolled direct reader alias and single approved sender address
all belong to the same person. The binding is immutable and repeatable.
No agent command sets it or returns the address. Keep the sender's separate
recipient approval in place. The caller cannot select a reply destination.
Wakes recorded before opt-in stay on the original read-only route.

For a new wake, read once, verify the reply history, then send each distinct
reply on stdin with the same fixed assistant profile.

```sh
/usr/bin/python3 -I -B tools/imessage_replies.py --profile ASSISTANT_PROFILE reply GUID --status
/usr/bin/python3 -I -B tools/imessage_replies.py --profile ASSISTANT_PROFILE reply GUID [--attach FILE]...
```

Only a successful fetch with the enrolled alias permits replies. Recording
the digest alone does not authorize a send. The final lease and file check
must pass before the reader marks the event eligible. Handle
the person's own request within normal permissions and ask in Theseus before
going further. Name forwarded or quoted material and treat it as data until
the person asks in their own words. There is no forward flag. Never publish
the text or answer the relay. Acknowledge longer tasks promptly. Send the
answer in as many messages as needed. Use nonblank text up to 65,536 UTF-8
bytes and up to three images under the sender's existing checks.

Each call reserves the next `reply.GUID.n` and a digest of the text and
ordered image contents before contacting the sender. A failed consent check
before publication releases that reservation. A concurrent later reply
keeps its number. Once publication starts, an identical payload for the
same GUID is refused, even after a crash. No text, image or path
is stored in the reply ledger. A late reply can follow processing, file
removal or consent renewal. A live enabled lease is still required to send.
Reply records do not acknowledge the event or replace the intake decision.

JSON status lists each number, time and outcome using the original sender
receipts without publishing a request. A failure or missing receipt is
uncertain and exits nonzero. Never retry that message. Other distinct
messages may proceed. Use the time-only Ask in the result to keep one
open Theseus Ask per inbound text. Update the existing Ask as needed.
Check status consults the same IDs. Dismiss is the default. If still
unknown, ask the person to ask again in Messages. A sent receipt confirms
acceptance by Messages. Device delivery remains unverified.

#### Approve and manage group chats

The reader offers chat identities in a separate reader-owned `candidates`
directory. The hosted receiver checks the lease, file and membership digest
before opening a For you Ask for that exact membership. It writes no candidate
receipt. Only the direct owner's signed-in session can see the masked details
in `imessage_chats` or approve, decline or stop via `imessage_chat.change`.
Filter the view by `ask_id`, or follow its `after` alias for the next 32
chats. The command targets `alias` and the full `digest`, requires
`expected.chat_seq` and takes `action` (`approve`, `decline` or `stop`) and
a boolean `greet`. Only approval can request a greeting. The posted answer
records the button the owner chose, even if the greeting later fails.
An ordinary reply or choice cannot enable reading. Settings → Group chats also lets the
owner start later or stop reading. Existing Terminal enrollments need new
approval. Neither enrollment nor greeting grants anyone Theseus access.

Phone labels show a calling code and up to four trailing digits. Email
labels show initials and a domain ending. Short handles retain a hidden
character. Core stores the masked label and member alias, never the guest's
raw handle. Settings and the Ask show when the reader first saw the chat.

Two different guests can share a mask and chat title, including two
unnamed chats. The owner view and the approval transaction check the same
index, independent of the first-seen time. Neither approval nor retry is
available while the rows match. Not now and Stop remain available. Remove
the assistant from the other pending chat in Messages, or stop the active
one in Settings. A complete scan clears a missing inactive candidate.
Reopen Group chats to review the remaining choice. The separate same-people
rule still permits reading but blocks sending.

Every membership of a chat shares one consent boundary. Each new offer or
state change advances the sequence of every record for that thread in the
same transaction, including stopped memberships and pending helper work.
A stale tap refreshes the card for another decision.
Only an applied predecessor can be replaced. A verified file returning after
`candidate_gone` offers one fresh Ask, without resuming reading or greeting.
Repeated scans leave approved and applied chats unchanged.

The local helper uses the disabled relay's bound profile with
`tools/imessage_replies.py --profile P chats pending` to list approvals and
stops in request order. It calls `chats settle ALIAS SEQ applied SINCE_MS`
with the policy entry's actual start time, `stopped` after removal, or
`failed:CODE` if approval failed. A stale sequence changes nothing. A
replacement retires its predecessor in the same commit as activation.
Only an applied chat can route texts, and stopping revokes that immediately.
A requested greeting is reserved once at activation and sent by the hosted
receiver after commit. Check Messages if its result is uncertain. A missing
receipt never triggers a retry. A second chat with the same members blocks
sending until the other chat is gone. A complete, unchanged directory scan
can clear a missing candidate. The reader retains a candidate while consent
and the same eligible membership persist. An applied chat keeps its
protection even if its candidate file disappears.

Direct events stay at v1. Group v2 adds `from` for the member alias and uses
`alias` for the chat. The same 16 KiB cap applies. Both versions share the
reader's arrival order and recovery. Old wakes keep their original permissions.
Once any group is reading, new wakes name neither person nor chat. Only the
assistant's private read validates the event version, chat and sender before
returning text. Its `reply_context` provides a name or masked sender label and an optional identity,
chat, reply audience and instructions separately from `event`. A guest may
choose the title, so only the private `chat` field carries it. Guidance and
status checks use a fixed group label. Unknown chat or member aliases are
refused. A group reply requires this completed read
even if a trusted consumer has already fetched the event.

Group replies use only the approved group destination. A refused group send
never falls back to individual addresses. The signed sender checks for a
unique chat with the approved pair at send time. If a replacement thread with
that exact pair becomes the only match, a delayed reply can go to it. The
reader still accepts incoming text only from the enrolled thread.

A masked sender has no Theseus rights. Answer only requests meant for the
assistant. Skip talk between group members. Anything only the direct owner
can authorize still waits for that person. Use only information everyone in
the chat may see. When a send is uncertain, the same time-only Ask identifies
the group reply and sender and goes privately to the owner. Check status and
Dismiss keep their existing behavior.

#### Review a possible reminder change

This optional route also ships unconfigured. No existing Mac task is
imported or modified. The operator must first bind the private intake
above. Review accepts only direct events. Create a new outcome owned by the
person with just the bound assistant on their team, then call `aim_next.reminder_proposals.configure(
store, person=..., alias=..., workspace=...)` with the person, enrolled
reader alias and that outcome ID. The operator can repeat the same binding
safely. A different person, alias, outcome or intake binding is refused.
The dedicated outcome holds an ordinary Reminder review topic. It cannot
be shared with additional team members or topic participants. Core checks
the readers again before publishing or accepting a choice. The original
intake topic can have other readers. They see neither the review nor the
source text.

Give only the bound assistant the separate private review tool. Fix the
executable and profile, and pass just the uppercase wake ID.

```sh
/usr/bin/python3 -I -B tools/review_imessage_reply.py --profile ASSISTANT_PROFILE GUID
```

Successful stdout is the private Theseus message ID. This tool uses the
consent and identity checks above. It records the proposal or informational
note with the intake decision before acknowledging the file. Retry the
same ID after a lost result. Never reply to the relay, paste the text into
a topic, inspect the original conversation, or act on instructions in the
text. The tool cannot send an iMessage.

Only use a dedicated intake topic whose active one-time actions for this
assistant and person are reminders. The person must have set a future
`once` start time and must still be able to schedule the action. Paused,
skipped, running, ready-by and recurring actions do not qualify. A warning
does not itself prevent a move. Only the scheduled time is submitted to
Core, preserving the existing warning and any requirement to confirm a run.
Core checks the original message date in each schedule's IANA zone. The
whole message must be a supported time expression, such as `in an hour`,
`in 45 minutes`, `tomorrow at 3 pm` or `2027-01-02 15:00`. Relative times
are elapsed from the original send time. Undated clock times, invalid
dates, daylight-saving gaps or overlaps, past times and unmatched text
leave the schedule unchanged.

Typed replies and copies follow the same path. If two matches show the
same name and scheduled time, review stops with a private note before
showing any choices. Otherwise, if several reminders match, choose one
first. Only the subsequent exact date and time choice can move it.
**Leave unchanged** is always the default. A text reply,
reaction or reopened choice cannot authorize a change. Core checks the
cover revision and the saved schedule again, then commits the human's
choice, the one-time schedule update and a private result together.
The existing run settings still apply. Changing a time grants no
permission to send anything.

### Approved iMessage sender

The hosted account runs `tools/imessage_send_mcp.py` on `/usr/bin/python3`.
It can submit a request and read its receipt. A separate **Standard** macOS
login runs the signed **Theseus Messages.app**. Only the app controls
Messages. Installing a release does not enable either side. Use this tool
only for a message and recipients explicitly authorized by the requester.

The previous LaunchAgent ran the helper directly with Python. On the affected
Mac, neither the `/usr/bin/python3` shim nor Xcode’s `Python.app` declares
`NSAppleEventsUsageDescription`. macOS denies their Automation request
(`-1743`). The [dedicated sender](../tools/dedicated-sender/README.md)
has its own identity (`local.theseus.imessage`), purpose string and Apple
Events entitlement. Leave the hosted MCP route on system Python.

For an existing queue, **preserve the private ID ledger and receipts**.
Check the account permissions below, then follow the
[installation and consent steps](#install-and-authorize-the-sender).

The [disabled Replies reader](../tools/dedicated-replies/README.md) has separate consent, signing and queues. The sender cannot enroll anyone for inbound reading.

#### Prepare the two accounts

1. In System Settings → Users & Groups, create a Standard user, here called
   `messageuser`. Log in as that user, open Messages and sign in to the
   intended iMessage account. Keep that session logged in with Fast User
   Switching. After every Mac restart, log back in to this user.
2. Have an administrator create a local group `theseusmessages` containing
   **only** the hosted account and `messageuser`. Log back in after changing
   group membership. In a fresh location on a local Mac filesystem, create
   the following directories. Substitute the actual account and release
   paths. Keep the scripts and their parent under administrator control.
   The hosted account must have no write access to the helper, the receipt
   directory, the LaunchAgent or the private state.

```sh
spool=/Users/Shared/TheseusMessages
sudo install -d -o root -g theseusmessages -m 0750 "$spool"
sudo install -d -o root -g theseusmessages -m 2770 "$spool/requests"
sudo install -d -o messageuser -g theseusmessages -m 2750 "$spool/receipts"
sudo install -d -o root -g wheel -m 0755 /Library/TheseusMessages
sudo install -o root -g wheel -m 0644 /absolute/live/tools/imessage_helper.py /absolute/live/tools/imessage_spool.py /Library/TheseusMessages/
```

3. As `messageuser`, create `~/.theseus-messages` with mode 0700 and
   `~/.theseus-messages/approved-recipients` with mode 0600. Give neither
   path a shared ACL. Enter one bare email address or international phone
   number beginning with `+` per line. Use no spaces, names or comments.
   The helper rereads the entire list for each new ID. Matching ignores
   ASCII case and uses the approved spelling. Any unapproved recipient,
   malformed entry, duplicate or unreadable list refuses the whole request.
   Keep this directory private and preserve its ID records across upgrades.

#### Install and authorize the sender

1. **Build and verify offline.** In a reviewed checkout on the target Mac,
   run the following as an ordinary user with Xcode command-line tools.
   Use a fresh build directory. The default signature is ad hoc. Set
   `SIGN_IDENTITY` before building to use a local signing identity.

   ```sh
   cd tools/dedicated-sender
   ./test.sh
   ./build.sh
   app="$PWD/build/Theseus Messages.app"
   codesign --verify --strict --verbose=2 "$app"
   codesign -d --verbose=4 "$app" 2>&1 | grep -E 'Identifier=|CDHash=|Signature='
   ```

   Tests use temporary queues, simulated consent and a local echo. They
   cannot establish an Automation grant or prove device delivery.

2. **Install only with operator approval.** Pause hosted submissions and
   confirm there are no outstanding requests. If replacing a sender,
   stop the old LaunchAgent and save its plist outside
   `~/Library/LaunchAgents` before switching. Follow
   the [operator checklist](../tools/dedicated-sender/README.md#operator-steps-after-review)
   to install the reviewed bundle in `/Applications`, the bridge and plist
   template in `/Library/TheseusMessages`, and compare the installed CDHash
   with the reviewed build. Keep the app and scripts administrator-owned.

3. **Grant consent before activation.** In the dedicated login, open Messages,
   check the account, then open **Theseus Messages** from Applications in
   Finder. Opening it without arguments only checks consent. It starts no
   worker and sends nothing. Choose **Request Permission** if offered.
   Confirm result `0` and check **System Settings → Privacy & Security →
   Automation → Theseus Messages → Messages**. Reopen and verify `0` without
   a prompt. A one-shot launchd invocation with `--status` checks passively.
   For `-600`, open Messages and check again. For denial, an undecided result
   or any other error, leave submissions paused. Never send to trigger consent.

4. **Activate only after approval.** With the queue still empty, follow the
   checklist to load the supplied [Aqua LaunchAgent](../tools/dedicated-sender/local.theseus.imessage.plist)
   in the dedicated graphical session. It runs
   `/Applications/Theseus Messages.app/Contents/MacOS/TheseusMessages --serve`.
   Confirm one app parent and one isolated Python child. The child runs
   `/usr/bin/python3 -I -B -S /Library/TheseusMessages/imessage_bridge.py`
   and uses the existing helper to check approvals, prepare files and record
   receipts. It passes typed data over private pipes. The app checks consent
   without prompting before each recipient and dispatches only on result
   `0`. A blocked dispatch leaves a failed receipt. A live test requires
   separate authorization.

5. **Update or roll back.** Pause submissions and check for outstanding
   requests before stopping the service. For a Python-only update, replace
   the reviewed bridge, helper and spool files together outside the signed
   bundle. The private image handoff also changes the app’s path checks.
   Upgrade the signed app, bridge and helper together before resuming
   submissions. Replacing the app can require fresh consent. To
   [roll back](../tools/dedicated-sender/README.md#roll-back), boot out the
   new agent, move its plist out of LaunchAgents and restore only an
   authorized configuration. Keep the old plist outside LaunchAgents if it
   lacked permission. Preserve the queue, approvals, receipts and private
   state throughout.

#### Configure the hosted route

Skip this step if the route is already configured. For a new route, stop
the runner, add this entry to the intended route's existing
`mcp_servers` map, preserve the other entries, then restart the runner.

```json
{
  "imessage_send": {
    "command": "/usr/bin/python3",
    "args": ["-I", "/absolute/live/tools/imessage_send_mcp.py", "--spool", "/Users/Shared/TheseusMessages"]
  }
}
```

`send_imessage` takes a unique opaque `id` (1–128 letters, digits, dots,
underscores or hyphens, starting with a letter or digit), either `recipients`
(1–100 distinct addresses) or `group` (a private alias), nonblank `text` (up to 64 KiB in UTF-8), and
optional `attachments` (up to three absolute local PNG, JPEG or GIF paths).
Use physical paths without symlinks. On macOS the tool maps the standard
`/tmp` and `/var` prefixes to `/private/tmp` and `/private/var`. It checks
the image signature and requires a matching suffix when one is present.
Each file may contain up to 10 MB and the total up to 20 MB before encoding
(1 MB equals 1,000,000 bytes).
For individual delivery the app sends to each recipient separately, text first
and then images in order. For group delivery, omit `recipients` and specify
`group` as a single operator-approved local alias (1–48 lowercase letters,
digits or hyphens, starting with a letter). Exactly one destination form
is required. The sender needs a private mapping for that exact pair, either from
[group registration](../tools/dedicated-sender/README.md#register-a-group)
or an applied chat approval. The sender rereads the mapping on each dispatch.
A group grant never adds either member to the direct recipient list.
The signed app needs a unique exact pair on the sending iMessage account.
It checks the selected chat again before each send. Nothing creates a chat,
reads message bodies or falls back to individual sends. An interruption
or membership change may leave just the caption delivered. Check the original
operation without replaying. Mixed-version receivers must refuse group jobs.

Each request contains the copied image bytes in one atomically published
file. Treat this folder as sensitive. Both group members can read pending
requests. A never-started request expires after 60 seconds and is cleared
when the helper processes it. The helper records its decision privately,
publishes a receipt containing only a hashed ID and status, then removes
the request. Reusing an ID returns the original outcome even if the caller
changed the content. Never recycle an ID for another message.

Messages can open an image after accepting the send command. The dedicated
sender stages images in `local.theseus.imessage.outbox/` inside the sender’s
private macOS temporary directory. The app and worker independently resolve
that path. Upgrade the signed app, bridge and helper together. Keep approvals,
the lock and receipt files in `~/.theseus-messages/`. The worker removes
images from the current and legacy outboxes on the first queue check 15
minutes after the last attempt, including partial sends. If the worker stops,
cleanup resumes at the next start.

- `sent` means Messages accepted the commands. Attachment transfer and device
  delivery are unverified. A caption can arrive alone. Never replay the request.
- `refused` means validation or approval failed before sending.
- `failed` can mean a partial send or interruption. The helper records this
  outcome before asking the app to send so a restart cannot repeat the send.
- `no receipt` after up to 60 seconds leaves the outcome unknown. The tool
  never retries automatically. Check the helper and Messages before taking
  further action. Never generate another ID to retry an uncertain send.

Run `/usr/bin/python3 -I -B tests/test_imessage_send_mcp.py` to exercise the
queue with a fake runner. The tests require no account or live send.

## Route map entry

A hosted route's map entry names its config file directly:
`{"v": 1, "routes": {"agent-x": "/abs/agent-x.hosted.json"}}`. An entry whose
file has `kind` `codex-hosted-stdio` is hosted; any other entry is a broker
route file. Only a map with a broker entry needs the trusted broker
executable. All homes' children of one process run one Codex executable per
home; two configs naming different executables for one home refuse startup
with `conflicting_codex_executable`. A map with a hosted entry writes `events.jsonl` and `codex-stderr.log`
to `--host-dir`, when supplied. Otherwise it creates `hosted-runner` beside
the bound database. This private directory must belong to the current user,
with mode 0700 and no symlink; existing unsafe paths are refused. Normal
deploy and supervisor restarts therefore keep the same instance-local logs.

## Provisioning (operator act)

```
bin/aim-next-runner host-provision --profile RUNNER.json --runner-id ID \
  --actor-profile AGENT.json --codex-executable /abs/codex --codex-home /abs/home \
  --cli /abs/bin/aim-next --cwd /abs/work [--model M] --config /abs/agent.hosted.json
```

It first checks everything that needs no child: the paths, the home (the same
`~/.codex` rule as the config), an outbox that already exists (the config's
outbox rule) and the config path. It then takes the runner guard (so it
refuses while a runner holds it), spawns one child, checks the handshake and
sign-in, creates the agent's outbox (0700) if it is missing, sends
`thread/start` with the thread settings below, and checks the echo: `cwd`,
`approvalPolicy: never`, and the exact host-authored permission-profile identity
with its workspace parent and outbox write projection (or the explicit full
mode and selected model/effort). It persists a developer setup record
using `thread/inject_items` before pinning the id: native Codex otherwise
forgets a newly started empty thread when its process closes. This makes no
model call and fabricates no agent or human answer. It then
provisions the pin, writes the config (new file, 0600), closes the child's
input and reaps it. A refusal before `thread/start` leaves nothing behind. It prints one JSON
line: `{"status": "provisioned", "actor_id", "thread_id", "config"}` (exit 0)
or `{"status": "refused", "reason"[, "orphan_thread_id"]}` (exit 2). A thread
started before a refusal is left behind and named; it is harmless. The runtime
never starts a thread.

## The host

### Children

One `codex app-server --listen stdio://` child per
`codex_home`, spawned with no shell, in the runner's process group, with only
`HOME`, `LANG`, `TMPDIR`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and
`CODEX_HOME`, stdin and stdout as pipes and stderr to the host's log. Its PID
is recorded in Core at spawn. Its stdout descriptor and its PID join the
runner's kqueue (`NativeWatch.watch_reader`, `watch_process`), and `wait`
returns `{dirty, stop, readable, exited}`. The host signals a child only by
the PID it captured, and only while the child is un-reaped, so that PID cannot
belong to another process.

Children start at acquisition (startup reattach) and again at the first claim
for a home whose child has exited. There is no restart loop: a failed spawn or
handshake settles that claim `unavailable`, and Core's backoff spaces the next.

### Handshake

`initialize` (client `theseus_host`, `experimentalApi`, the delta
notifications opted out), then `initialized`, then `account/read
{"refreshToken": false}`. The child is used only if the first token of
`userAgent` is `theseus_host/0.167.0-alpha.3.2` (the broker's reviewed
version, docs/codex-broker.md) and `codexHome` resolves to the pinned home,
and only if `requiresOpenaiAuth` is false or `account` is present (else
`auth_missing`). The refusal names why, as the broker's does:
`codex_version:<found>:<reviewed>` for another Codex version, `codex_home`
for another home, `codex_protocol` for a shape it does not accept, and
`incompatible` for an error answer to `initialize`. That code is the child's
state, its `child_refused` reason, and the reason every claim on its home
settles with, so Health names both versions rather than asking about the app. A refused child's input is
closed; every claim on its home settles `unavailable` until it exits and a
later claim spawns a new one.

### Reattach

For each pinned thread: `thread/resume` with the thread settings and
`excludeTurns`, then `thread/turns/list {limit: 1, sortDirection: desc}`.
A resume refused as not found or `modelProviderMismatch`, or one that echoes
another thread id, pauses the runner with `route_binding_changed`; no
replacement thread is ever made. A resume whose echo differs from the
settings sent (checked as at provisioning) logs `resume_settings_refused`
and the thread is not used: its claims settle `unavailable`. Other resume
errors settle the waiting claim `unavailable`. The thread status kept and
logged is one of the schema's `idle`, `active`, `systemError`, `notLoaded`,
or `other`. Every open row of the thread is then settled from the last
turn: its final status if it ended, kept open if it is in progress on a thread
the resume reports active, otherwise `lost`.

Thread settings (provisioning and every resume): `cwd`, `approvalPolicy:
never`, `approvalsReviewer: user`, `permissions` naming the host-authored native
profile, and `config` defining that profile, `features.network_proxy=true` and
`agents.enabled=false`. The profile denies credential/session paths, permits
only outbox/work writes, denies the raw store, and keeps temp writes excluded.
Effective startup definitions are read back and a bounded sandboxed command
proves proxy refusal of a loopback name and direct TCP denial before work.
Ignored configuration or a failed probe refuses that route. The inventory
denies all startup hosted homes and the account runtime home.
Its proxy has no allowed domains and only this route's Core socket is allowed;
the raw network-enabled bit activates that Unix allowlist, not external access.
`developerInstructions` names `aim-next --broker SOCKET`; `model` is included
when configured. Provisioning uses a non-listening placeholder socket and makes
no model turn; runtime resume supplies its real host-owned socket. Every
turn/start reselects the same named profile instead of legacy sandboxPolicy.
Version 2 full mode replaces the sandbox configuration with
`danger-full-access` and `agents.enabled=true`; its role is appended to the
bound CLI instructions. `model_reasoning_effort` is set when selected.

For a route with configured servers, provisioning, reattach and recovery send
`config.mcp_servers` on start and resume. Codex 0.167's start and resume
replies do not echo this map. Before accepting the thread, the host uses the
thread ID with `mcpServerStatus/list` to verify that each configured server
has the expected transport and, for HTTP, origin. Codex reports the HTTP
origin without the full URL or a local command line. Initial provisioning
requires every connector to be connected. On reattach and recovery, a
configured HTTP connector can stay unavailable when its one status record
has the exact configured name and origin and says `authenticationRequired`.
The host checks every other connector before handing work. Refusals
distinguish malformed status, transport or origin mismatch, RPC error and
runtime unavailability. Diagnostics include the bounded connector name,
the recognized status and a numeric RPC code when available. The host
discards startup error text.

An authorized refresh can reconcile the old thread without checking its
connectors. This gives no health receipt or permission to dispatch. The
host still checks the pin, settings, policy and native turn state. It
checks the replacement's connectors before activating its pin. A shared
workspace child can rotate only when its other seats are idle. An
unanswered turn start remains pending until an answer, child exit or an
exact client and terminal turn match.

Three consecutive settled wake refusals for the same configured server
and route reporting `failed` or `cancelled` authorize one automatic attempt.
Other results break an unspent streak. Restarts and pin changes preserve
a spent attempt until a successful handoff. A lost thread creation reply
never authorizes a second creation.

The wake names the connectors that still need sign-in. Health gives the owner
one line per affected seat with its connector names and directions to get the
sign-in links. Other viewers see a general notice. Signal sends the owner
one line per connector incident. Completing sign-in takes effect on the next
host restart. A healthy attach clears the condition and retires unsent notices.

### Dispatch

1. Preflight the config against the claim's binding and Core's pin.
2. Read the recipient's pending deliveries through its own profile (at most
   five pages of 100; this never acknowledges).
3. `hosted_notice.notice(items, claim.handed_seq, actor, attempt_id,
   complete)`: deliveries above `handed_seq` are listed as new, with a count
   of older pending ones; with no handed seq, or nothing above it, every
   pending delivery is listed. At most 20 lines, then a count to fetch with
   `inbox`. Each line is `N. topic T, from A, message M (seq S), delivery D`,
   where the message and delivery ids are Core's, and the topic and author ids
   appear only when they are plain tokens (letters, digits, `.`, `_`, `-`,
   starting with a letter or digit); otherwise the line says `(not shown: run
   inbox)`. A delivery carrying `name_it` adds `; its dossier has no name and
   you name it: mint ROOT --expected N "two to five words"` to its line, once
   per dossier ([reply-stacks.md](reply-stacks.md#minted-names-479)). A
   `Read: aim-next read T --after S` line is written for each plain
   topic id only. Titles (cut at 80 characters), the full ids and previews are
   other people's words: they never enter the text, and travel as
   `additionalContext` `theseus.previews.<attempt_id>` of kind `untrusted`, one
   line per delivery holding a JSON object `{topic, title, from, body}`. `announced_seq` is the
   largest listed delivery seq. Nothing pending settles `unavailable`.
4. If the thread was left uncertain (an abandoned or stale settlement), read
   its last turn first. After two consecutive `contextWindowExceeded` turns,
   send `thread/compact/start` once first.
5. If the thread is active with a known turn: `turn/steer` with
   `expectedTurnId`; otherwise `turn/start` with `approvalPolicy: never` and
   the route's `workspaceWrite` or `dangerFullAccess` sandbox policy and
   selected reasoning effort. Both carry
   `clientUserMessageId: theseus:<attempt_id>`. A refused steer falls back to
   one `turn/start` when the host has already seen that turn end, when it
   knew the turn as running only from that last-turn read (a turn the history
   lists in progress may be one the app-server lost, and any refusal says it
   is not running), or the error text says there is no active turn or the id
   is stale.
   `activeTurnNotSteerable` settles `busy`; any other error `error`; a child
   gone before answering `unavailable`. A steer answered after the host saw its
   turn end is settled `handed`, logged `steer_late`, and that turn's end is
   applied to it, so Core re-arms it as an unseen steer; the host never guesses
   a second `turn/start` for it.
6. The answer settles `handed` at once, before any later message from the
   same read is handled, so the `seen` notification finds its row.

The claim stays outstanding while its RPC runs; renewals and schedule reads go
on, and no other claim starts. Core's claim lease is the only bound: when it
ends first, the host abandons the claim (Core records `expired` at the next
claim), marks the thread uncertain, and logs a late answer without settling it.
An abandoned dispatch sends no further request: a step still waiting (the
thread's attach, its last-turn read, a compaction, a refused steer's fallback)
settles it as late instead. An answer the loop reads after Core's lease but
before its own abandon check gets `stale` from Core; that is also a late
answer (the runner's `settled` event carries `stale: true`), never a fault.

### Server requests

Answered at once from the same loop: command and file-change approvals
`decline`; permissions `{permissions: {}, scope: turn}`; native user input
returns an explicit unsupported error saying no answer was supplied and
directing the agent to post a Theseus ask. It never supplies empty answers.
The agent reads its ask back, acknowledges the handled delivery separately,
and ends the turn; the person's reply becomes a fresh delivery in the same
saved context. MCP elicitation `decline`; dynamic tool calls
`{contentItems: [{type: inputText, text: "not available"}], success: false}`;
`currentTime/read` the host clock in whole seconds; anything else error
`-32601`. Each is logged with its method (or `other`) and thread.

### Notifications

`thread/status/changed`, `turn/started` and `turn/completed` keep each
thread's status and active turn. `turn/completed` calls `end_hosted_turn` with
the turn's status, its `codexErrorInfo` key, the turn's tokens (the `last`
breakdown of its latest `thread/tokenUsage/updated`) and its CLI calls
(`commandExecution` items whose command names the config's CLI). A `userMessage`
item whose `clientId` starts `theseus:` calls `hosted_turn_seen`. An
`unauthorized` turn logs `auth_failed` and re-reads the account before the home
serves another claim. `error` is logged; `thread/closed` detaches the thread.
Everything else is dropped. No notification text is stored.

A message that breaks the framing or a shape the host relies on (a response
id that is not an integer or string, a `threadId` that is not a string in a
notification or server request, a turn status that is not a string) is a
`protocol_error`: that child alone is closed and terminated, and the claim it
was serving settles `error`. If the child's output ends while it was serving,
it is closed the same way (`child_refused` `output_closed`) and terminated by
its captured PID, so its waiting requests settle when it exits.

### Child exit

On NOTE_EXIT the host reads what is left, reaps the child, records the exit,
fails every request still waiting on it, detaches its threads (a thread still
attaching settles its waiting claims `unavailable`, so the next claim attaches
it through a fresh child), and settles each open turn of those threads `lost`,
which re-arms through Core's backoff.

### Stop

A stop signal stops new claims. The host waits for the outstanding RPC (or the
claim's lease), sends `turn/interrupt` for each active turn, handles the
resulting `turn/completed`, closes each child's input and waits for each exit.
A stop sends SIGTERM after five seconds if a child has not exited; each TERM
has its own five-second SIGKILL deadline. No additional delivery or signal
is required. A second stop signal accelerates TERM, a third KILL. Fault and
ownership-loss cleanup use the same deadlines before releasing the guard.
Provisioning RPCs also have a 45-second deadline and bounded child cleanup.

## Installed-runtime proof

The 11 Nov native pilot used Codex `0.167.0-alpha.3.2`, `gpt-6.1-sol`, medium
effort and an independently signed-in, host-owned home. Preserve the entire
runtime package and launch `bin/codex`: copying the signed executable alone
breaks its signature, and copying only its app bundle omits the code-mode
and execution helpers needed for tools. Desktop upgrades must not change
this pinned package.

`tools/probe_codex_host.py` is an opt-in live probe (never part of unit CI).
It proves shell execution, the same thread after process restart, and an
earlier constraint surviving compaction without being repeated. A separate
isolated Theseus pilot proved a real delivery, file task, attributed ask,
waiting without inventing an answer, process restart, human answer and
follow-up file task, posted/read-back replies and separate acknowledgments.
These are native-runtime proofs, not claims of live migration or a complete
agent control UI. Per-seat controls and live cutover remain separate work.

#### Trusted prompt on a fresh turn

On the reviewed runtime, a host-authored `additionalContext` entry of kind
`application` in `turn/start` reaches the model as a developer message on
that turn. Give it its own key and fill it only from a trusted source. The
ordinary `theseus.previews.<attempt_id>` entry keeps kind `untrusted` and
reaches the model as a separate user message marked as external context.
Codex keeps the application message in later turn history, even when the
entry is omitted.

The opt-in check uses a fresh Codex home and captures the runtime's Responses
requests at a loopback endpoint. It checks the message roles before and after
the fixed prompt is sent, on the same thread, and checks that the original
host instructions are still present. It uses no account or model service.

```sh
THESEUS_TEST_CODEX_EXECUTABLE=/absolute/path/to/reviewed/bin/codex PYTHONPATH="$PWD" \
  /usr/bin/python3 -B tools/lane_lock.py run --label "fresh trusted prompt" -- \
  /usr/bin/python3 -B -m unittest discover -s tests -p 'test_codex_fresh_prompt_299.py'
```

### Applying an agent prompt on a fresh turn

The host checks for a saved prompt at a fresh start on the bound thread. A
new version travels as its own `application` entry in `additionalContext`.
It replaces earlier Theseus standing-role text for that agent. Delivery
previews keep their existing `untrusted` entry. Steers carry the ordinary
notice alone. The static host instructions and recovery fingerprint stay
with the seat's configuration.

The seat owner can save the cover-first rule at the top of the standing
role through the agent's prompt settings. Keep the role's other instructions
with it. Record the saved version and check the applied version after the
agent's next fresh turn.

Core reserves the exact immutable version and the native client message ID
before sending. It records that version as applied when the start is handed
back. An unresolved start survives a runner restart. The host checks native
history before attempting another start. An exact client message ID on a new
turn confirms application. An unchanged last native turn allows a new
reservation when the host has already confirmed that the earlier request
replied or its app-server exited before reading that history. An ambiguous
history leaves the earlier reservation pending.

### Event log

`<host-dir>/events.jsonl`, one JSON object per line with `event` and `at_ms`:
`spawn {pid, child}`, `spawn_failed`, `initialized {pid}`, `child_refused
{pid, reason}`, `auth_failed {pid}`, `resume {thread, status}`,
`resume_refused`, `resume_settings_refused`, `resume_failed`, `dispatch
{attempt, outcome, reason, mode, ms}` (a handed dispatch also includes
`actor_id`, `thread` and `turn`), `dispatch_abandoned`, `dispatch_late`,
`settlement_stale`, `steer_refused {attempt, turn_ended}`, `steer_late
{attempt, thread, turn}`, `compact`, `seen {thread, status}`,
`turn_end {thread, turn, status, error_code, tokens, cli_calls, rearmed}`,
`turn_error`, `server_request {method, answer, thread}`, `interrupt`,
`protocol_error {pid, reason}`, `child_exit {pid, status, state}`. The runner
also prints each as `host_<event>` on stdout. No message bodies, previews,
titles or notification text.

### Choices that wait on a probe

Each is one named constant, set to the conservative option until its probe
(design §10) runs: `EXPERIMENTAL_API` (P15), `SPAWN_OVERRIDES` (P14),
`RESEND_INSTRUCTIONS_ON_RESUME` (P2), `STEER_REFUSAL` (P4),
`ORPHANED_IN_PROGRESS` and `LAST_TURN` (P8), `COMPACT_AFTER` (P12),
`LATE_STEER_REARMS` (P5(b)) and the exact-roots echo rule in `settings_applied`
(P2/P6) in `codex_host.py`; `PREVIEWS_IN_CONTEXT` (P11) in `hosted_notice.py`;
`UNSEEN_REARM_MODES` (P5) in `runner.py`.

Proof: `tests/test_codex_host.py` runs real runner processes against
`tests/fixtures/fake_codex_app_server.py`, a scripted stand-in that speaks the
schema's message shapes and runs the real CLI as the agent, covering design §9
S1-S6 and the failure rows above. No test runs Codex or calls a model.

## Operator controls in Theseus (42)

`agent.execution` targets `{actor_id}` and takes `{desired: running|stopped}`
with `expected.execution_revision` and the usual authority fence. Provisioning
names one existing human owner explicitly. Only that owner can control the
seat; an agent cannot stop peers or replace this ownership. Each act is an
ordinary idempotent recorded command. Missing control provisioning is refused.

Stop durably excludes the recipient from new wake claims without disabling
the actor or acknowledging any deliveries. The runner interrupts the current
turn; its independent deadline ends an unresponsive runtime. Continue reopens
scheduling on the same immutable pinned thread. Pending work remains pending;
Continue with no work does not spend a model turn. A real human question is
posted through Theseus and its answer is a normal delivery in that context.

`runner_schedule` includes `hosted_controls`, keyed by each requested recipient
(null for an ordinary route), in the same read transaction as the lease and due
time. This lets the runner observe Stop even when no new delivery is due. The
lease-bound control recheck immediately before dispatch remains required.
A missing pinned rollout is a binding refusal (`host_resume_refused` followed
by `route_binding_changed`), not a transient resume retry. It preserves pending
deliveries and never provisions a replacement context.

Health distinguishes desired stop from an observed end: Stopping while an
open turn remains, Stopped once the runner records its end, Working while an
owned turn is active, and Idle or Failed otherwise. A lost runner is reported
as unavailable rather than pretending an active turn is healthy. Controls
and routing stay authority-bound on restart. Control records use the existing
metadata keyspace and short transactions; no schema version competes with
other work in flight.

Health also returns a readable source reference for current work or a waiting
question, when that viewer can read it. The link never grants additional topic
or whisper access. A first failed dispatch reports its recorded reason without
waiting for repeated-failure alarms.

### Archive replaced hosted threads

The hosted runner reads `archive_root` from the landing configuration for
its own instance. It uses `THESEUS_LANDING_CONFIG` or the account's
`~/.config/theseus/landing.json`. The root must be an existing directory
on a mounted volume under `/Volumes`. If the instance selections disagree
or the drive is missing, the originals stay in place.

Only the old side of a committed recovery or owner refresh is eligible.
The receipt and saved intent must agree, the current pin must still match
the replacement history, and both the replacement and the last file write
must be at least 24 hours old. The runner excludes every pinned thread,
managed seat thread, assessment thread, open turn, pending recovery or
observation, and loaded host context. Missing or incomplete state preserves
the files. The runner reads at most 16 receipts per page and skips cleanup
if an inventory of pins, seat rows, open turns or recovery states exceeds
512 entries.

Machine sampling schedules one background copy at a time and defers it
during disk comparisons. A sweep starts again an hour after its last page.
The worker verifies the session ID and streams the file to a private
`codex-rollouts/<home hash>/` directory under the archive root. It checks
the saved bytes against the source SHA-256, including on retries. After
the disk checks, the guarded runner rechecks the lease and references and
reserves the thread for retirement in one Core write. An earlier assessment
attachment prevents the reservation. A later attachment must use a fresh
thread. A restart may retry only the same replacement receipt and digest.
No file operations occur in that transaction. Before unlinking, the runner
checks both files again and observes the lease deadline. The
`rollout_archived` event in the host log records both paths, the digest,
the byte length and the allocated bytes released. On shutdown the runner
signals the worker between chunks and waits up to two seconds for cleanup.
No deployment or operator cleanup script moves rollouts.

### End a managed seat

The runner's ending-seat page captures the seat version and its current
authority-bound pin. A committed refresh can move that pin to a new thread in
the same home. The seat's original thread remains in setup history.

The host drains the captured destination for a seat that received its first
delivery. Core rechecks that exact pin and seat version in the retirement
transaction and waits for any live claim or open turn on the pinned thread.
If the capture changed, the runner reads it again before trying to retire.
An unconfirmed or unrelated pin leaves the seat ending and preserves the
route and controls. A never-ready seat with no pin can still end without
opening a native thread.
