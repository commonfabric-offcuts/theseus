# Theseus Messages for macOS

Theseus Messages is the signed macOS app that asks for permission to control
Messages and sends to approved recipients. The [hosted MCP route and queue](../../docs/codex-hosting.md#approved-imessage-sender)
retain the existing individual route, recipient file, request IDs and private
ledger. A group request uses one local alias. The app reads chat membership
on the sending iMessage account for group requests only. It never reads
message history or sends chat metadata back to the caller.

## Build and verify offline

Use a reviewed checkout on macOS 13 or later with Xcode command-line tools, system Python 3 and Messages installed. Run as an ordinary user in this directory. The build needs a fresh output location. Its default ad hoc signature is for this Mac. To use a local signing identity set `SIGN_IDENTITY`.

```sh
./test.sh
./build.sh
app="$PWD/build/Theseus Messages.app"
codesign --verify --strict --verbose=2 "$app"
codesign -d --verbose=4 "$app" 2>&1 | grep -E 'Identifier=|CDHash=|Signature='
```

For an unpacked standalone source package, pass the absolute path of the checkout’s `tools` directory to `./test.sh`. Tests build a disposable signed app, compile the real handler, check the entitlement, simulate permission decisions, launch the isolated queue child and exercise typed arguments with a local AppleScript echo. All queues and addresses are temporary fixtures. The existing MCP suite runs last. Actual permission and delivery remain unverified.

## What runs

* Finder opens a consent check only. It has no worker and cannot send. Only **Request Permission** can ask macOS, and only when consent is undecided. A one-shot launchd job can use `--status` for a passive numeric result without UI.
* The per-user LaunchAgent starts the same signed executable with `--serve`. The app stays the parent. It starts `/usr/bin/python3 -I -B -S /Library/TheseusMessages/imessage_bridge.py` on private pipes. This child imports the existing helper and calls its locked drain with a replacement runner. Python issues no Apple Events. Routine updates to the three external Python files leave the app signature intact.
* The helper selects approved addresses and prepares images. It persists a failed receipt before the first effect. For individual sends the bridge forwards each address, text and generated paths in a separate length-prefixed JSON list. Group mode forwards one typed list with the reserved marker, both operator-approved handles, text and generated paths. The app reads only from its child. Each dispatch requires a fresh passive permission result of zero. A compiled handler gets typed arguments on the main thread and sends text, then images, through the first iMessage account. No arbitrary send command, external listener or URL handler exists.
* The parent acknowledges success only after the entire handler returns. Denial, error, crash or timeout leaves the operation failed or unconfirmed. A sent receipt means Messages accepted the commands. Attachment transfer and device delivery are unverified. Never replay a failed or unknown request under another ID.

A negative acknowledgment fails only the current request. If the pipe breaks,
times out or returns an unknown response, the worker stops immediately. On
restart the helper publishes the interrupted ID’s saved failure without
resending it. Untouched requests remain queued and follow the original
validation and expiry rules.

## Register a group

1. Start a blue iMessage conversation with exactly the sender account and
   the two people. A person on either side can start it in Messages. The
   app has no ability to start a chat. Verify the actual iMessage identities
   being used, including phone versus email. Both other addresses must
   already be on the sender's private approval list.
2. After release, update the hosted tool and spool module, signed application,
   bridge, helper and spool module together. Stop the worker with the queue
   empty before switching. Keep the permission, backup and restart checks
   below. The new helper refuses group requests through the legacy runner.
   In the same administrator step install the reviewed registration helper
   from this directory alongside the other Python files using
   `sudo install -o root -g wheel -m 0644 register_group.py /Library/TheseusMessages/`.
3. In a private terminal in the dedicated sender login, run
   `/usr/bin/python3 -I -B -S /Library/TheseusMessages/register_group.py old-well`.
   The numbered list appears only there. Do not share the screen or transcript.
   Pick the two exact addresses used by the other participants. Verify both
   and confirm by typing the alias. Registration requires a local terminal,
   does not contact Messages, and adds a new alias without overwriting
   existing mappings. To change a manual mapping, pause submissions and the
   worker, check the queue is empty and have the operator securely archive
   the old mapping before re-registering.
4. With explicit authorization submit a single request with group set to
   `old-well`, no recipients, and a fresh ID. Confirm a single conversation
   received the picture and caption. Check both devices. A sent receipt
   alone only means Messages accepted the commands. Never repeat a live
   test under a fresh ID to resolve uncertainty.

The sender reads the exact pair in the private owner-only approved-groups.json
and requires one matching chat on its iMessage account. No match, duplicate
matches, missing access or an
unexpected member stop the operation. Phone and email handles must match
exactly, including case. A chat title alone never selects a destination.
The signed script rechecks the account, chat ID and member handles before
each command. Messages cannot lock membership between a check and a send.
Changes during dispatch can lead to partial or uncertain delivery. Each
request has one durable receipt. No group error triggers individual sends.
The group mapping remains private during upgrades and rollback.

## Apply a chat approval

The optional, separately installed `apply_groups.py` runs one pass. It needs
the multi-chat reader and the matching hosted Core commands. It never starts
Messages or the reader. The operator supplies `--once HOST CLI PROFILE` to
the installed copy under `/Library/TheseusMessages`, using the isolated
system interpreter with `-I -B -S`. HOST is the hosted login, CLI is the
absolute path of the hosted `tools/imessage_replies.py` and PROFILE is its
absolute operator profile. Keep the launcher, `group_policy.py`, helper and
spool module together in the administrator-owned directory. Never run a
checkout as root. Installation, operator configuration, migration of any
old single-chat policy and activation are separate operations.

The launcher only runs the CLI as HOST. It reads a JSON list from
`--profile PROFILE chats pending`, oldest first. The other login in
`theseusmessages` runs the file worker, which checks the approving person,
the private policy and the exact candidate in the shared candidates
directory. Chat IDs use SHA-256 of the GUID and byte-sorted handles joined
by single LF bytes, without a trailing LF. Only the first 12 hex digits
appear in a group alias, so the worker verifies the full identity.

The worker locks sender state and then the reader directory. It stages the
new private sender pair before changing the policy and drops any old pair
afterward. A private change marker prevents dispatch to either affected
alias during recovery. Under both locks, the reader checks the full pending
list for the one matching request before processing another chat. Equal
timestamps can put the interrupted request anywhere in that list. The
launcher checks the returned alias against the same list and uses Core's
sequence for that alias. The marker binds the original approval and exact pairs
to both possible policy states around the rename. If a retry differs in
approver, chat identity or affected entries, both aliases remain blocked
and Core stays pending. Each new or replaced entry gets its own
`since_ms` start time, independent of the digest and retained on replay.
The policy rename commits the change. A retry
reconciles the registry from that policy before looking for a candidate,
which the reader may already have removed. If the host exits after the
worker removes the marker, a conflicting retry still leaves Core pending.
The worker reports a failure only when the affected aliases still show
the state before the write. Direct grants stay independent.
The launcher calls `chats settle ALIAS SEQ RESULT` as HOST with `applied SINCE_MS`,
`stopped` or `failed:CODE`. Core settles a replacement and its predecessor
together. A false `settled` result means to read pending records again.
An interrupted write or uncertain CLI result needs another pass. No
diagnostics include chat data.

## Image handoff

Messages may accept the caption and file commands before its transfer service
opens the file. If the service cannot open it, the caption may arrive alone.
Use the sender account’s private macOS temporary directory for outgoing images.
The app and worker independently check the system directory returned by
`_CS_DARWIN_USER_TEMP_DIR`. Both ignore environment overrides and require
the sender to own the directory with mode 0700. The worker
creates `local.theseus.imessage.outbox/<request hash>/` there with directory
mode 0700 and file mode 0600. Only images go there. The original private
directory retains the approved recipients, lock and receipts. Both old and new
image locations are pruned after 15 minutes, including after a partial send.

For this upgrade, pause submissions, check for an empty queue and stop the
agent before switching the app, bridge and helper together. Have the
administrator save the previous app, bridge, helper and plist outside their
active locations for rollback. Install the helper from the same reviewed tree
before running the comparisons in step 3. Keep the service stopped if any
comparison fails. The signed app checks the new image path, so rebuilding it may
require fresh Automation consent. Keep every existing ID record. Verify
permission before activation and obtain separate authorization for a new
test. Confirm both parts with the recipient. Never replay an earlier send.

## Operator steps after review

Keep hosted submissions paused throughout migration. Building grants no authority to install, switch services or send a test.

1. Confirm the [two-account setup](../../docs/codex-hosting.md#prepare-the-two-accounts) from the hosting guide. The dedicated standard login must own `/Users/Shared/TheseusMessages/receipts` and its private `~/.theseus-messages` directory (0700), with `approved-recipients` (0600) and the original ID records. The spool root must be root-owned. Check no jobs are in flight and no requests are pending. Stop on any outstanding request. Do not delete or move it.
2. If replacing an existing sender, record its LaunchAgent label, path and state in the Messages login. Stop the old agent if loaded and save its plist outside LaunchAgents for rollback. Prevent its automatic reload during the check. Leave the hosted MCP settings alone.
3. With administrator approval, stage the reviewed build once. The app, bridge and template destinations must be absent. From the integrated, trusted source directory the administrator can use the following block. Compare the installed CDHash with the reviewed build.

```sh
(
set -eu
lib=/Library/TheseusMessages
dest="/Applications/Theseus Messages.app"
app="$PWD/build/Theseus Messages.app"
for target in "$dest" "$lib/imessage_bridge.py" "$lib/local.theseus.imessage.plist"; do
    test ! -e "$target" && test ! -L "$target" || exit 1
done
cmp ../imessage_helper.py "$lib/imessage_helper.py"
cmp ../imessage_spool.py "$lib/imessage_spool.py"
codesign --verify --strict "$app"
sudo install -o root -g wheel -m 0644 imessage_bridge.py local.theseus.imessage.plist "$lib/"
sudo ditto --noacl "$app" "$dest"
sudo chown -R root:wheel "$dest"
sudo chmod -R u=rwX,go=rX "$dest"
codesign --verify --strict --verbose=2 "$dest"
codesign -d --verbose=4 "$dest" 2>&1 | grep -E 'Identifier=|CDHash=|Signature='
)
```

Keep the app and helper files under administrator control. Do not re-sign the installed app during consent. Rebuilding an ad hoc bundle can require approval again. Leave platform protections enabled.

4. In the dedicated Messages login, open Messages and confirm the intended account. Open **Applications → Theseus Messages** in Finder. Select **Request Permission** if shown. Approve the macOS dialog for **Theseus Messages** only. Look for result **0** and check **System Settings → Privacy & Security → Automation → Theseus Messages → Messages** is on. Close and reopen the app. Verify 0 without prompting. Record the name, result and switch state without capturing private chats. No worker, new request or receipt should appear during the check.
5. Stop until the operator confirms consent and authorizes activation. For -600, open Messages and repeat the check. For denial (-1743), undecided (-1744), incorrect attribution or any other failure, leave the service paused. Do not reset other permissions or send to trigger a prompt.
6. For an authorized switch with an empty queue, install the reviewed template in the Messages login. If replacing a sender, verify the previous service is stopped and its plist saved first.

```sh
(
set -eu
label=local.theseus.imessage
agent="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
test ! -e "$agent" && test ! -L "$agent" || exit 1
mkdir -p "$HOME/Library/LaunchAgents"
install -m 0600 "/Library/TheseusMessages/$label.plist" "$agent"
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
launchctl print "$domain/$label" | grep -E 'state =|program =|pid =|last exit code'
)
```

Verify the named executable stays running with one isolated Python child and the prior helper is absent. Verify the queue remains empty. Keep that login active. An outbound test needs a separate explicit request.

### Roll back

Pause submissions and confirm no request is outstanding. As the Messages user, stop the new service and move its plist to a fresh location outside LaunchAgents.

```sh
(
set -eu
label=local.theseus.imessage
agent="$HOME/Library/LaunchAgents/$label.plist"
backup=$(mktemp -d "$HOME/theseus-sender-rollback.XXXXXX")
launchctl bootout "gui/$(id -u)/$label"
mv "$agent" "$backup/"
)
```

Preserve all state and receipts. Restore a saved, authorized configuration only after the new service has stopped. If the former service lacked permission, keep its plist outside LaunchAgents so login cannot restart it. Leave submissions paused until the operator verifies an authorized sender.
