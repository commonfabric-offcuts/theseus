# Mail watcher for Kalyan

The Mac operator provisions a dedicated `mail` agent actor without a hosted seat and an owner-only profile bound to the target instance. Add that actor and Kalyan to the Mail topic in Kalyan’s outcome. The watcher validates that the profile belongs to `mail` before opening the inbox. If Core is temporarily unavailable at startup, it retries the same profile with delays capped at 30 seconds. A rejected binding stops the watcher. The topic ID and Kalyan’s actor ID are explicit launch arguments.

Keep the Gmail app password at `~/.config/theseus-mail-watcher/app-password` with mode `0600` in a `0700` directory. The watcher accepts the groups as pasted and removes whitespace. It refuses a missing, symlinked or group-readable password file before connecting. The LaunchAgent and its logs contain no credential. Its private state directory holds the cursor, one pending mail preview with any ready attachment references, and the CLI outbox.

Tony or Cynthia supplies the private `~/.config/theseus-mail-watcher/approved-senders` file on the Mac. Set mode `0600` and put one approved address per line. Keep the list on the Mac. Reload the job after changing the list. If the file is missing, unsafe, empty or malformed, the watcher leaves the cursor and mail alone and posts one setup notice.

[Kalyan’s send tool](codex-hosting.md#kalyans-approved-recipient-sender) uses the same list and app password. It reloads the list for each send.

Generate the LaunchAgent with the exact paths and topic ID for the released instance.

```sh
/usr/bin/python3 -I /absolute/live/tools/mail_watcher.py \
  --account theseuskalyan@gmail.com \
  --mail-profile /absolute/private/mail.profile.json \
  --topic t-EXACT_MAIL_TOPIC_ID \
  --write-launch-agent "$HOME/Library/LaunchAgents/com.theseus.mail-watcher.plist"
```

Load the job in the Mac user’s login session. For a deliberate stop, boot it out of the same domain.

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.theseus.mail-watcher.plist"
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.theseus.mail-watcher.plist"
```

The generated job requests a restart after a failed exit and throttles starts to 30 seconds. Regenerate the installed plist before reloading the job to apply those settings. A missing or unsafe file, invalid binding, rejected password, or changed UIDVALIDITY stops the watcher successfully so launchd waits for the operator. After correcting the setup, load the job again with the same cursor.

On first start, one UID search records the newest inbox UID and the count of earlier emails. Kalyan receives one start notice with that count. Older emails stay in Gmail. Later starts, notifications and reconnects search only past the saved UID. The inbox is opened read-only and waits for [IMAP IDLE](https://www.rfc-editor.org/info/rfc2177/) updates between searches.

The watcher reads the top `Authentication-Results` field on the Gmail IMAP connection and uses results from `mx.google.com`. A direct message needs an approved From address and Gmail’s DMARC pass for its domain. A forwarded message needs an approved Gmail account in the `smtp.mailfrom` forwarding form on the same passing SPF or DKIM result. A held email stays in Gmail. Its notice shows its validated bare sender address, up to 80 characters, and any attachment names marked “Not attached: sender not approved”. If the address is unavailable or uses unsupported syntax, the notice shows a fixed phrase. The rest of the message stays in Gmail.

Mail admitted by the sender policy creates one addressed Tell with its sender, subject, date and a text preview. An attachment is uploaded only when Gmail reports an aligned DMARC pass and the original From address matches the allowlist. An approved auto-forwarding account can deliver the preview. If the original sender does not qualify, any files stay listed as “Not attached: sender not approved”. Each upload keeps its MIME filename and content type. Kalyan can save it with `aim-next attachment ATTACHMENT --message MESSAGE --out FILE`. Files over 25 MB remain listed as “Not attached: over 25 MB”. After the 100 MB combined limit is reached, the remaining files are listed as “Not attached: over 100 MB total”. The limits count decoded bytes in units of 1,048,576. Referenced inline images smaller than 20 KB are omitted. The watcher lists unreadable parts and leaves truncated MIME payloads in Gmail. When MIME formatting is defective but the bytes still decode, it includes the files and a formatting note in the preview.

An attached or inline-forwarded email (`message/rfc822` or `message/global`) downloads as one file. It uses the original filename when provided, and `forwarded email.eml` otherwise. Directly embedded messages use standard email line endings. Transfer-encoded internationalized messages contain the decoded bytes. Files inside the email stay inside it, and the whole file counts toward both upload limits.

Headers and filename labels stay on single lines. If rendering an approved email fails, the watcher sends a one-line placeholder with its UID and error class. Each verified media upload uses a stable operation derived from the mail UID and attachment position. The watcher saves the preview and ready references before posting, then advances the cursor after Core confirms the message. Refused posts and interrupted connections retry with a delay from 3 to 60 seconds and retain the pending UID. A restart uses the saved operation identity. For an older pending preview or one prepared under a different list, the watcher checks the original operation without sending it. A confirmed existing post advances the cursor. An unposted preview goes to a content-free hold notice. An uncertain receipt leaves the UID pending.

The watcher supplies `mail_delivery` separately from the Tell body through standard input. When Gmail reports a DMARC pass for the From domain and the exact From address matches the allowlist, the evidence records `admission_path: dmarc_allowlist` and the matched `approved_from` address. A recognized forwarding path takes precedence and records `admission_path: forwarded` with a null `approved_from`. Under Tony's Gmail policy, only the DMARC allowlist path qualifies to carry a request. DMARC verifies domain alignment, and the check recognizes only the documented Gmail forwarding markers. [DMARC specification](https://www.rfc-editor.org/rfc/rfc9989.html#section-4.1)

Kalyan can consider a clear request in the watcher-provided `mail_delivery.request` when `instruction_eligible` is true in a Core read of the new addressed Tell. The request contains a new subject and the opening note before recognizable reply or forwarding boundaries. The full Tell remains available as information, including quoted material and attachment files. Attachment contents are information. Forwarded mail, automatic notices, unreadable previews, and uncertain content stay informational. Kalyan asks in Theseus when a request is unclear. The same tool and recipient permissions apply.

The owner-only `status.json` in the state directory records the watcher's state, when that state began, process start time and last confirmed email post time in Unix milliseconds. It records the target instance and database path after Core confirms the binding, and keeps that scope for early setup stops on the same private profile. A retry records its delay and error class, and an expected stop records its reason. A continuous retry keeps its first timestamp until a poll succeeds. Posting an email still updates the last-post time during a polling outage. If the same private profile has a verified scope, startup binding retries show in Health and keep their first timestamp after binding recovers, until the first successful poll. Mail previews and credentials stay out of this file.

Health reads only the default Mac status file for the bound instance and database. It shows when the watcher started or began retrying, the last confirmed email, and a known setup-stop reason. A stopped or failed watcher is red immediately. A retry is red from ten minutes after it began. An unrecognized reason gets a generic label. Health receives no job arguments, paths, account information, or free text from the status file.

After a release verifies, deployment compares the old and new trees for `tools/mail_watcher.py`. A changed watcher is restarted once if its LaunchAgent is loaded for this checkout and the new script still exists. The receipt records the kickstart result, including a skipped or failed restart. An unchanged watcher or a dry run leaves the job alone. A same-head recovery deploy finishes a pending restart after verification. If the earlier kickstart might already have run, the receipt marks it unconfirmed. Check the recorded result and the loaded job before retrying an unconfirmed or failed kickstart by hand. A deliberate unload can leave the last reported status until the job is loaded again.

For the live smoke check, use one authorized email and record when it reaches the inbox, when the Mail topic receives it, and when Kalyan wakes. Confirm one archived start notice and one post for the authorized email, and verify the under-30-second wake target. Use one unapproved test email to confirm that the Mail topic receives the hold notice with filenames and no uploaded files, and the original stays in Gmail. The pre-release fixture uses a synthetic mailbox and sender list.
