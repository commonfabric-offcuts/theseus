# Passkey records

The passkey migration adds four tables for the people listener and preserves
pre-existing records and local listener authentication.

- `person_passkeys` ties an opaque user handle and a unique credential ID to a
  person, RP ID and credential public key. The counter, nonzero history,
  timestamps, suspension and revocation are recorded with that credential.
- `person_setup_links` ties the SHA-256 digest of a setup secret to a person,
  issuer, expiry and use time.
- `person_sessions` ties the SHA-256 digest of a session secret to one person
  and their credential, and records the authority ID and epoch at issue.
  Expiry and termination are retained with their timestamps and end reason.
- `person_challenges` holds the challenge, ceremony, origin, RP ID, expiry,
  use time and the setup link or sign-in person it belongs to.

The database rejects session credentials owned by a different person and
passkey records assigned to agents. Bindings stay fixed after issue. A used
link or challenge stays used, and a credential keeps its nonzero history.
Core supplies random handles, secrets and challenges and stores setup and
session secrets as SHA-256 digests.

Use the explicit migration command on a disposable copy for the upgrade and
rollback rehearsal. A rollback discards setup links and challenges if there
are no passkeys or sessions. Any passkey or session row stops rollback,
including a suspended or revoked passkey or an ended or expired session.

## Issue a setup link from the Mac

Use `aim-next-admin add-actor --kind human` for a new person, then use
`aim-next-admin passkey-setup-link --profile /absolute/operator.json --person ID --origin HTTPS_ORIGIN`.
Copy the full HTTPS origin from the local people-listener configuration.
The command validates the address format. The result includes a link
with a secret after `#` and a one-hour expiry. Copy the link privately to
the intended person. The same command can issue a link for an existing
person, including the operator.

Opening the link keeps it available. The setup challenge lasts up to five
minutes and is bound to that link, ceremony and origin. A successful
registration saves the credential and consumes both the link and the
challenge together. People use a separate sign-in ceremony after setup.

After registration, the browser saves Paper, Editorial, Vivid and Compact
where the device has no saved choice. The verified setup reply identifies the
enrolled person. On the first signed-in app start, the marker applies Broken
out if their paragraph preference is absent. The Dim owner selects view 1
when Core has no saved Dim revision and there are no existing choices to
recover. It clears the marker after Core confirms a stored revision. The
empty view leaves all rows visible until the person dims something.
Bookends, System and Quiet are stored as absent values,
so a later setup on the same browser can apply a preset in those slots.

## Sign in and session lifetime

The people listener uses discoverable credentials without a list of accounts
or credential IDs. The sign-in challenge ticket expires in five minutes and
is bound to the listener's origin and authority. An in-flight ticket also
expires when the listener restarts. A verified assertion supplies the person
from its saved credential and matches that credential's user handle. Core
records the used challenge, updates the credential counter and creates the
session in one write. Zero may repeat until the first nonzero counter. After
that, only a larger counter can create a session.

The session token contains an ID and a secret. Only the digest of that secret
is stored. A session ends after 30 days or seven days of recorded inactivity,
whichever comes first. The session lookup can record activity once per hour in
its own transaction. A lookup records an expired session's end reason.

## End access

### People administration

The configured Mac server actor can manage People through either listener.
The people listener compares the actor from the verified session with the
Mac listener's configured actor. Core rechecks the active session in each
transaction. The HTTP bootstrap reports `people_admin: true` for this actor.

The operator opens **Settings → People** or follows `?people`. Search
finds **Passkeys**, **Add a person** and loaded card titles without
requesting a directory. Closing the dialog clears the list and any setup
link. Other readers see no People entry or search result. A direct People
link opens Health for them.

On a topic, **People settings** in a person's pill menu opens People at
that person's card and focuses the name. A link with `?people&person=<id>`
opens the same card for the operator. The People link in Health opens the list.

While a visible operator People page has no live feed, it validates the
session every 30 seconds. The check uses `X-AIM-Session-Check: passive` on
bootstrap and on the page read used to renew a bearer. These lookups and
the live stream's checks leave the session's last activity unchanged. When
the session ends, the page clears its People list and any displayed link.

- `people_admin {cursor?, limit?}` lists people, including people who are
  switched off. Rows carry `id`, `name`, `enabled` and `operator`.
- `people_passkeys {person_id, cursor?, limit?}` lists recorded passkeys with
  their ID, creation time and last use. Revoked and suspended times may be null.
- `people_sessions {person_id, cursor?, limit?}` lists current live sessions,
  with the credential ID and creation, last-use and expiry times.
- `people.register` takes `args: {name}`, registers a unique name for the
  new person, and issues their first setup link in the same commit.
  The result includes the person's identity and the same setup fields as
  `people.setup_link`. Registration and access changes publish an `actors`
  directory change in the reader's actor changes window.
- `people.setup_link` takes `target: {person_id}` and uses the configured
  people listener origin. A committed result gives its expiry. The original
  response adds `result.setup_url`. A replay or operation read cannot reveal
  the URL again.
- `people.revoke_passkey` takes `target: {person_id, credential_id}` and ends
  sessions for that credential.
- `people.sign_out_all` takes `target: {person_id}` and ends their sessions.
- `people.set_enabled` takes `target: {person_id}` and `args: {enabled}`.
  Switching off ends their sessions. Switching back on allows a fresh sign-in.
  The Mac operator can revoke their own passkeys and sign out their own
  sessions. Their actor stays enabled so the Mac door remains available.

People commands take the normal authority fence and operation ID.
Credential keys, token digests, and setup secrets stay out of all list and
operation reads. The view cursors use the last returned item's ID.
Cancel and Escape dismiss Settings during a People command or its directory
update. Switching topics in this tab keeps unconfirmed actions for the
same login. Signing out clears them. Reopening the action checks the original
receipt. If the result is still unknown, a retry keeps the original
operation ID and arguments, including the name for Add. A setup address
that arrived after dismissal stays private. Make a new link if needed.

Signing out ends the current device's session. The local operator can use
`aim-next-admin passkey-list --profile /absolute/operator.json --person ID`
to find a credential, then `aim-next-admin passkey-revoke --profile /absolute/operator.json --credential ID`
to revoke it and end every session made with it. To disable the person and
end all their sessions, use `aim-next-admin person-disable --profile /absolute/operator.json --person ID`.
Disabling a person also disables their Core actor.

The people listener should use the Store returned by `for_person_session`
for the whole request. The Store checks the same session inside each
transaction, including the final transaction of a staged media write. The
session result and transaction must agree on the acting person. Media can
keep staged bytes for an authorized retry while its intent is pending. Only
the final transaction can make the media available.
