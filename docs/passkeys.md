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
