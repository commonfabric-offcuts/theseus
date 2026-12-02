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
