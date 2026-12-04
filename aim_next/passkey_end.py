from __future__ import annotations

"""End one person session, one credential's sessions, or a person's access."""

import hmac

from .contract import Refusal
from .delivery import _now_ms
from .passkey_setup import decoded, encoded, token_parts
from .passkey_sign_in import SESSION_MAX_IDLE, require_person_session, session_refusal
from .validation import _identifier


def _operator(store, db, issuer_id):
    if store.person_actor is not None or store._actor(db, issuer_id)["kind"] != "human":
        raise Refusal("FORBIDDEN", "Use the local operator to manage passkeys")


def _end_sessions(db, column, identifier, now, reason):
    # Preserve the actual first reason when an expired row is first examined
    # during an operator action. The scope column comes from the callers.
    idle_until = "(COALESCE(last_used_ms,created_ms)+?)"
    db.execute(
        f"UPDATE person_sessions SET ended_ms=max(created_ms,?),end_reason=CASE "
        f"WHEN expires_ms<=? AND expires_ms<={idle_until} THEN 'expired' ELSE 'idle-expired' END "
        f"WHERE {column}=? AND ended_ms IS NULL AND (expires_ms<=? OR {idle_until}<=?)",
        (now, now, SESSION_MAX_IDLE, identifier, now, SESSION_MAX_IDLE, now),
    )
    return db.execute(
        f"UPDATE person_sessions SET ended_ms=max(created_ms,?),end_reason=? "
        f"WHERE {column}=? AND ended_ms IS NULL",
        (now, reason, identifier),
    ).rowcount


def credential_bytes(value):
    try:
        return decoded(value, 1, 1023)
    except ValueError:
        raise Refusal("INVALID_ARGUMENT", "Use the recorded passkey ID") from None


def person_record(db, person_id):
    row = db.execute("SELECT enabled FROM actors WHERE id=? AND kind='human'", (person_id,)).fetchone()
    if row is None:
        raise Refusal("PASSKEY_PERSON_REQUIRED", "Choose a registered person")
    return row


def revoke_passkey(db, credential_id, person_id=None):
    credential = credential_bytes(credential_id)
    row = db.execute("SELECT person_id FROM person_passkeys WHERE credential_id=?", (credential,)).fetchone()
    if row is None or person_id is not None and person_id != row["person_id"]:
        raise Refusal("PASSKEY_UNKNOWN", "There is no recorded passkey with this ID for the selected person")
    now = _now_ms()
    revoked = db.execute("UPDATE person_passkeys SET revoked_ms=max(added_ms,?) WHERE credential_id=? AND revoked_ms IS NULL",
                         (now, credential)).rowcount
    ended = _end_sessions(db, "credential_id", credential, now, "passkey-revoked")
    return {"credential_id": credential_id, "person_id": row["person_id"], "sessions_ended": ended,
            "revoked": True}, bool(revoked or ended)


def set_person_enabled(store, db, person_id, enabled):
    changed = bool(person_record(db, person_id)["enabled"]) != enabled
    if changed:
        db.execute("UPDATE actors SET enabled=? WHERE id=?", (enabled, person_id))
        store._actor_directory_change(db)
    ended = 0 if enabled else _end_sessions(db, "person_id", person_id, _now_ms(), "person-disabled")
    return {"person_id": person_id, "sessions_ended": ended, "enabled": enabled}, bool(changed or ended)


class PasskeyEnd:
    def sign_out_person(self, token):
        if self._person_access is not None:
            try:
                token_parts(token)
            except ValueError:
                raise session_refusal() from None
            if not hmac.compare_digest(token, self._person_access[0]):
                raise session_refusal()

        def close(db):
            now = _now_ms()
            session = require_person_session(db, self.binding, token, now)
            db.execute("UPDATE person_sessions SET ended_ms=max(created_ms,?),end_reason='signed-out' WHERE id=?",
                       (now, session["id"]))
            return True

        self._operator_write(close, "signed out", "passkey sign-out", allow_person_session=True)
        return {"signed_out": True}

    def list_person_passkeys(self, person_id, issuer_id):
        _identifier(person_id, "person_id")

        def read(db):
            _operator(self, db, issuer_id)
            person_record(db, person_id)
            rows = db.execute("SELECT credential_id,rp_id,added_ms,last_used_ms,revoked_ms,suspended_ms FROM person_passkeys "
                              "WHERE person_id=? ORDER BY added_ms,credential_id", (person_id,))
            return [dict(row, credential_id=encoded(row["credential_id"])) for row in rows]

        return {"person_id": person_id, "passkeys": self._passkey_read(read)}

    def revoke_person_passkey(self, credential_id, issuer_id):
        credential_bytes(credential_id)
        receipt = {"credential_id": credential_id}

        def revoke(db):
            _operator(self, db, issuer_id)
            result, changed = revoke_passkey(db, credential_id)
            receipt.update(result)
            return changed

        self._operator_write(revoke, "revoked", "passkey revocation")
        return receipt

    def disable_passkey_person(self, person_id, issuer_id):
        _identifier(person_id, "person_id")
        receipt = {"person_id": person_id}

        def disable(db):
            _operator(self, db, issuer_id)
            result, changed = set_person_enabled(self, db, person_id, False)
            receipt.update(result)
            return changed

        self._operator_write(disable, "disabled", "person access change")
        return receipt
