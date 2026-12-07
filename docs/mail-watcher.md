# Mail watcher for Kalyan

The Mac operator provisions a dedicated `mail` agent actor without a hosted seat and an owner-only profile bound to the target instance. Add that actor and Kalyan to the Mail topic in Kalyan’s outcome. The watcher validates that the profile belongs to `mail` before opening the inbox. If Core is temporarily unavailable at startup, it retries the same profile with delays capped at 30 seconds. A rejected binding stops the watcher. The topic ID and Kalyan’s actor ID are explicit launch arguments.

Keep the Gmail app password at `~/.config/theseus-mail-watcher/app-password` with mode `0600` in a `0700` directory. The watcher accepts the groups as pasted and removes whitespace. It refuses a missing, symlinked or group-readable password file before connecting. The LaunchAgent and its logs contain no credential. Its private state directory holds the cursor, one pending mail preview, and the CLI outbox.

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

On first start, one UID search records the newest inbox UID and the count of earlier emails. Kalyan receives one start notice with that count. Older emails stay in Gmail. Later starts, notifications and reconnects search only past the saved UID. The inbox is opened read-only and waits for [IMAP IDLE](https://www.rfc-editor.org/info/rfc2177/) updates between searches.

Each new email creates one addressed Tell with its sender, subject, date, a text preview and attachment names. The watcher saves the formatted preview before posting. It advances the cursor only after Core returns a committed receipt. A restart retries the saved operation with the same identity, including a delivery interrupted after Core accepted it. If the mailbox’s UIDVALIDITY changes, the watcher stops and keeps its state for operator recovery. Review the saved cursor and pending operation before starting a new baseline.

For the live smoke check, use one authorized email and record when it reaches the inbox, when the Mail topic receives it, and when Kalyan wakes. Confirm one archived start notice and one post for the authorized email, and verify the under-30-second wake target. The pre-release fixture exercises a mailbox with 20 existing emails, reconnect, and restart without using the real mailbox or password.
