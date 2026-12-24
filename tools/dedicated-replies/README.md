# Theseus Replies

This standalone macOS reader is disabled by default. It has no outbound sender, board credentials, scripting interface or general search. Nothing here installs, loads or grants permissions to it. Enrollment and rollback are separate operational work. Outbound approval grants no read access.

## Offline verification

Run `./test.sh` on macOS 13 or later with Xcode tools. It creates an ad hoc signed, non-serving test app in a temporary directory, checks its signature and runs a separate fixture driver restricted to synthetic data. Production builds use `SIGN_IDENTITY` set to a stable code-signing certificate fingerprint and `./build.sh /fresh/output`. The signed executable supports only `/Applications/Theseus Replies.app/Contents/MacOS/TheseusReplies --serve` in its dedicated GUI login. The supplied LaunchAgent for `~/Library/LaunchAgents/local.theseus.replies.plist` is disabled and unloaded. Keep the signing identity and bundle identifier stable across upgrades. Changing either can invalidate Full Disk Access.

## Consent and records

The dedicated login owns `~/.theseus-replies` (0700), including `policy.json`, `state.sqlite3` and `status.json` (0600). Policy is one UTF-8 JSON object with sorted keys, no extra whitespace and an optional final newline. A synthetic example follows.

```json
{"account":"synthetic-account","alias":"sailor","chat":"iMessage;-;sailor@example.invalid","enabled":false,"generation":1,"handle":"sailor@example.invalid","host_uid":502}
```

The account is the exact Messages account GUID. The chat GUID, direct chat identifier, sole handle and sender must match. Alias is a local lowercase identifier. Each new consent uses a larger positive generation. Pause, revocation, an identity change or a safety failure invalidates previous authority. A new generation starts above the current highest message ROWID and after the activation time. A missed lease discards old authority. The reader can miss messages during an outage. It never backfills them. Keep the protected policy updated by atomic replacement.

Under the root-owned 0750 `/Users/Shared/TheseusMessages`, the dedicated login owns `replies` and the hosted login owns `reply-acks`, both 2750 with files 0640. The sharing group `theseusmessages` is limited to these two logins. Neither login may change the other's files. Extended access grants are unsupported.

* Published `replies/<GUID>.json` contains only `v` (1), `guid` (uppercase canonical UUID), `alias`, `generation`, `sent_ms` (Unix milliseconds) and `text`. The limit is 16,384 bytes including JSON escaping. Treat all text as untrusted. The reader cannot authorize an action.
* The hosted receiver must verify a fresh matching `replies/status.json` with only `enabled`, `generation` and `expires_ms`, and validate ownership, file size and event schema before delivery. It writes `reply-acks/<GUID>` containing exactly the ASCII GUID only after a processing commit or durable skip. It owns cleanup of receipts.
* Only the reader removes reply files. Its private ledger records pending IDs and hashes, retains duplicate tombstones and quarantines conflicts by ID without storing a second copy of the text. At most 128 records (2 MiB) can queue. A full queue pauses cursor advancement. Unacknowledged text expires after 24 hours. Private status contains only health codes and times.

Only the tested schema is supported. Dates are integer nanoseconds since the Apple epoch. The reader accepts plain UTF-8 or a length-delimited leading string in a supported Foundation typed stream. A single attribute run must cover the entire UTF-16 string. Multiple runs and partial runs are skipped. Link and detector metadata are ignored. Transfer markers and attachment placeholders are rejected. The reader checks edit, retraction, reaction and attachment columns separately and never interprets message summaries. Unsupported archives, edited or withdrawn messages, attachments and filename-like payloads are skipped. The filename filter can also skip prose ending in a known file extension, such as `send report.pdf`. The reader never unarchives objects. All acceptance evidence uses invented records. The real Messages schema, permissions, live event delivery and certificate continuity require separate authorized validation.

## Failure behavior

The reader expects a private Messages directory (0700) with owner-readable, single-link regular database and sidecar files. Apple files may have group and world read bits inside this directory. Group or world write, executable bits and ACL grants are refused. Deny-only ACLs are allowed only on the Messages directory and its source files. For WAL databases it requires the writer to have initialized both WAL and SHM sidecars. It watches WAL changes while active and checks every 60 seconds. A brief lock gets one retry after five seconds without extending consent. The reader defers an eligible row up to five seconds ahead of the snapshot clock, leaving the cursor before it. Larger future offsets are rejected. Each pass examines at most 64 new row IDs and 128 outstanding records. Only the private ID and hash history grows with processed events. A receipt that predates publication cannot remove a new record. The hosted login must publish receipts by atomic replacement.

The 90-second shared lease expires even if the reader cannot update it. A lost lease or changed policy, store, schema, permissions or cursor requires a new consent generation. If the private directory or its status file is unsafe, no diagnostic can be written there. A pause removes pending text from a safe spool. A full queue resumes after acknowledgment or expiry. Expiry runs on the first safe pass at or after 24 hours from the message timestamp, including after downtime. It needs only the private ledger and reply directory. Even if policy, receipts or the source database are unavailable, the reader removes expired pending files and abandoned writes without reading message bodies. Unsafe files stay pending until safe. When another health code takes precedence, private status includes `expired_ms` to report cleanup.
