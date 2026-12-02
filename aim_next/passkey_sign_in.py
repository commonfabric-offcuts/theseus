from __future__ import annotations

"""Discoverable passkey sign-in and the resulting people-listener session."""

import hashlib
import hmac
import json
import secrets

from .contract import Refusal
from .delivery import _now_ms
from .passkey_setup import CHALLENGE_AGE, MINUTE, configured_rp, decoded, encoded, token_parts, verify_ceremony


HOUR = 60 * MINUTE
DAY = 24 * HOUR
SESSION_MAX_AGE = 30 * DAY
SESSION_MAX_IDLE = 7 * DAY


def _sign_in_refusal():
    return Refusal("PASSKEY_SIGN_IN_REFUSED", "This passkey could not sign in")


def _challenge_refusal():
    return Refusal("SIGN_IN_CHALLENGE_CHANGED", "Start signing in again")


def _credential(db, credential_id, user_handle, rp_id):
    row = db.execute("SELECT p.* FROM person_passkeys p JOIN actors a ON a.id=p.person_id "
                     "WHERE p.credential_id=? AND p.rp_id=? AND p.revoked_ms IS NULL AND p.suspended_ms IS NULL "
                     "AND a.kind='human' AND a.enabled=1", (credential_id, rp_id)).fetchone()
    if row is None or not hmac.compare_digest(row["user_handle"], user_handle):
        raise _sign_in_refusal()
    return row


class PasskeySignIn:
    """One instance per people listener. Its in-flight challenge tickets end on restart."""

    def __init__(self, origin):
        self.origin = origin
        self.rp_id = configured_rp(origin)
        self._challenge_key = secrets.token_bytes(32)

    def _proof(self, store, nonce, expiry):
        binding = store.binding
        data = json.dumps(["theseus passkey sign-in v1", store.instance_id, binding["authority_id"],
                           binding["authority_epoch"], self.origin, self.rp_id, nonce, expiry],
                          separators=(",", ":")).encode("utf-8")
        return hmac.digest(self._challenge_key, data, "sha256")

    def begin(self, store):
        challenge = secrets.token_bytes(32)
        nonce = encoded(challenge)
        expires = _now_ms() + CHALLENGE_AGE
        ticket = f"{nonce}.{expires}.{encoded(self._proof(store, nonce, expires))}"
        verified = verify_ceremony(store, "authentication_options", self.origin, self.rp_id, challenge, credential_ids=[])
        return {"challenge_ticket": ticket, "options": verified["options"]}

    def _ticket(self, store, ticket):
        try:
            if not isinstance(ticket, str) or len(ticket) > 110:
                raise ValueError("invalid ticket")
            nonce, expiry, proof = ticket.split(".")
            expires = int(expiry)
            challenge = decoded(nonce, 32, 32)
            supplied = decoded(proof, 32, 32)
            if str(expires) != expiry or expires <= _now_ms() or not hmac.compare_digest(self._proof(store, nonce, expires), supplied):
                raise ValueError("expired or invalid ticket")
        except ValueError:
            raise _challenge_refusal() from None
        return nonce, challenge, expires

    def finish(self, store, ticket, credential):
        nonce, challenge, expires = self._ticket(store, ticket)
        try:
            credential_id = decoded(credential["rawId"], 1, 1023)
            user_handle = decoded(credential["response"]["userHandle"], 1, 64)
        except (KeyError, TypeError, ValueError):
            raise _sign_in_refusal() from None

        def available(db):
            if db.execute("SELECT 1 FROM person_challenges WHERE id=?", (nonce,)).fetchone():
                raise _challenge_refusal()
            return _credential(db, credential_id, user_handle, self.rp_id)

        observed = store._passkey_read(available)
        verified = verify_ceremony(store, "verify_authentication", self.origin, self.rp_id, challenge, credential=credential,
                                   public_key=encoded(observed["public_key"]), user_handle=encoded(user_handle),
                                   credential_id=encoded(credential_id))
        if verified["credential_id"] != encoded(credential_id):
            raise _sign_in_refusal()
        count = verified["sign_count"]
        session_id = secrets.token_urlsafe(18)
        secret = secrets.token_bytes(32)
        digest = hashlib.sha256(secret).digest()
        receipt = {}

        def sign_in(db):
            now = _now_ms()
            if now >= expires:
                raise _challenge_refusal()
            current = available(db)
            if current["public_key"] != observed["public_key"] or current["person_id"] != observed["person_id"]:
                raise _sign_in_refusal()
            if current["seen_nonzero"] and count <= current["sign_count"]:
                raise Refusal("PASSKEY_COUNTER_REFUSED", "This passkey could not sign in")
            person_id = current["person_id"]
            # The ticket needs no person before discovery. Commit its use with
            # the identity proved by the assertion and the new session.
            db.execute("INSERT INTO person_challenges(id,challenge,ceremony,origin,rp_id,person_id,expires_ms,used_ms) "
                       "VALUES (?,?,'sign-in',?,?,?,?,?)", (nonce, challenge, self.origin, self.rp_id, person_id, expires, now))
            db.execute("UPDATE person_passkeys SET sign_count=?,seen_nonzero=?,last_used_ms=? WHERE credential_id=?",
                       (count, int(count > 0 or current["seen_nonzero"]), now, credential_id))
            session_expires = now + SESSION_MAX_AGE
            binding = store.binding
            db.execute("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,"
                       "created_ms,last_used_ms,expires_ms) VALUES (?,?,?,?,?,?,?,?,?)",
                       (session_id, digest, person_id, credential_id, binding["authority_id"], binding["authority_epoch"],
                        now, now, session_expires))
            receipt.update(person_id=person_id, expires_ms=session_expires)
            return True

        store._operator_write(sign_in, "signed in", "passkey sign-in")
        return {"session_token": f"{session_id}.{encoded(secret)}", **receipt}


def session_refusal():
    return Refusal("PERSON_SESSION_REQUIRED", "Sign in with a passkey")


def _token(token):
    try:
        return token_parts(token)
    except ValueError:
        raise session_refusal() from None


def _session(db, binding, ident, digest):
    row = db.execute("SELECT s.* FROM person_sessions s JOIN actors a ON a.id=s.person_id "
                     "JOIN person_passkeys p ON p.credential_id=s.credential_id AND p.person_id=s.person_id "
                     "WHERE s.id=? AND s.authority_id=? AND s.authority_epoch=? AND s.ended_ms IS NULL "
                     "AND a.kind='human' AND a.enabled=1 AND p.revoked_ms IS NULL AND p.suspended_ms IS NULL",
                     (ident, binding["authority_id"], binding["authority_epoch"])).fetchone()
    if row is None or not hmac.compare_digest(row["secret_digest"], digest):
        raise session_refusal()
    return row


def _last_use(session):
    return session["last_used_ms"] if session["last_used_ms"] is not None else session["created_ms"]


def _expiry(session, now):
    idle_until = _last_use(session) + SESSION_MAX_IDLE
    if idle_until < session["expires_ms"]:
        return "idle-expired" if now >= idle_until else None
    if now >= session["expires_ms"]:
        return "expired"
    return None


def _session_facts(row):
    return {"session_id": row["id"], "person_id": row["person_id"], "expires_ms": row["expires_ms"],
            "last_used_ms": _last_use(row)}


def require_person_session(db, binding, token, now):
    """Check a session without side effects in an existing Store transaction."""
    row = _session(db, binding, *_token(token))
    if _expiry(row, now):
        raise session_refusal()
    return row


class PasskeySessions:
    def read_person_session(self, token, *, touch=True):
        """Authenticate outside a view. An occasional touch owns its own write transaction."""
        ident, digest = _token(token)
        binding = self.binding

        def inspect(db):
            return _session(db, binding, ident, digest)

        session = self._passkey_read(inspect)
        now = _now_ms()
        if not _expiry(session, now) and (not touch or now < _last_use(session) + HOUR):
            return _session_facts(session)
        facts = {}

        def refresh(db):
            current = inspect(db)
            now = _now_ms()
            expired = _expiry(current, now)
            if expired:
                db.execute("UPDATE person_sessions SET ended_ms=?,end_reason=? WHERE id=?", (now, expired, ident))
                return True
            facts.update(_session_facts(current))
            if touch and now >= _last_use(current) + HOUR:
                db.execute("UPDATE person_sessions SET last_used_ms=? WHERE id=?", (now, ident))
                facts["last_used_ms"] = now
                return True
            return False

        self._operator_write(refresh, "updated", "passkey session")
        if not facts:
            raise session_refusal()
        return facts
