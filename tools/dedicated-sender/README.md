# Theseus Messages for macOS

Theseus Messages is the signed macOS app that asks for permission to control
Messages and sends to approved recipients. The [hosted MCP route and queue](../../docs/codex-hosting.md#approved-imessage-sender)
keep their existing format, recipient file, request IDs and private ledger.
The app adds no inbound message access.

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
* The helper selects approved addresses and prepares images. It persists a failed receipt before the first effect. For each recipient the bridge forwards a length-prefixed JSON list containing address, text and generated paths. The app reads only from its child. Each dispatch requires a fresh passive permission result of zero. A compiled handler gets typed arguments on the main thread and sends text, then images, through the first iMessage account. No arbitrary send command, external listener or URL handler exists.
* The parent acknowledges success only after the entire handler returns. Denial, error, crash or timeout leaves the operation failed or unconfirmed. A sent receipt means Messages accepted the commands. Attachment transfer and device delivery are unverified. Never replay a failed or unknown request under another ID.

A negative acknowledgment fails only the current request. If the pipe breaks,
times out or returns an unknown response, the worker stops immediately. On
restart the helper publishes the interrupted ID’s saved failure without
resending it. Untouched requests remain queued and follow the original
validation and expiry rules.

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
