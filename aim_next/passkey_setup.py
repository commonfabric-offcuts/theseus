from __future__ import annotations

"""Local setup links and the single transaction that enrols a passkey."""

import base64
import hashlib
import hmac
import secrets
from urllib.parse import urlsplit

from .contract import Refusal
from .delivery import _now_ms
from .passkey_helper import PasskeyHelperError, run_ceremony
from .validation import _identifier


MINUTE = 60_000
SETUP_LINK_AGE = 60 * MINUTE
CHALLENGE_AGE = 5 * MINUTE


def encoded(value):
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def decoded(value, minimum, maximum):
    if not isinstance(value, str) or not value or len(value) > (maximum * 4 + 2) // 3:
        raise ValueError("invalid encoded value")
    data = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    if not minimum <= len(data) <= maximum or encoded(data) != value:
        raise ValueError("invalid encoded value")
    return data


def token_parts(token):
    if not isinstance(token, str) or len(token) != 68:
        raise ValueError("invalid passkey token")
    ident, separator, secret = token.partition(".")
    if not separator:
        raise ValueError("invalid passkey token")
    decoded(ident, 18, 18)
    return ident, hashlib.sha256(decoded(secret, 32, 32)).digest()


def configured_rp(origin):
    from .server import tailnet_authority

    try:
        if tailnet_authority(origin) is None:
            raise ValueError("missing origin")
    except ValueError:
        raise Refusal("PASSKEY_ORIGIN_REQUIRED", "Use the configured HTTPS tailnet origin") from None
    return urlsplit(origin).hostname


def verify_ceremony(store, operation, origin, rp_id, challenge, **values):
    request = {"operation": operation, "origin": origin, "rp_id": rp_id, "challenge": encoded(challenge), **values}
    try:
        return run_ceremony(store.path, request)
    except PasskeyHelperError:
        raise Refusal("PASSKEY_CHECK_REFUSED", "The passkey check did not complete") from None


def _link(db, ident, digest, now):
    row = db.execute("SELECT l.*, a.name, a.enabled FROM person_setup_links l JOIN actors a ON a.id=l.person_id "
                     "WHERE l.id=? AND a.kind='human'", (ident,)).fetchone()
    if row is None or not hmac.compare_digest(row["secret_digest"], digest):
        raise Refusal("SETUP_LINK_UNKNOWN", "This setup link could not be read")
    if row["used_ms"] is not None:
        raise Refusal("SETUP_LINK_USED", "This setup link was already used")
    if row["expires_ms"] <= now:
        raise Refusal("SETUP_LINK_EXPIRED", "This setup link has expired")
    if not row["enabled"]:
        raise Refusal("SETUP_LINK_UNKNOWN", "This setup link could not be read")
    return row


def _link_token(token):
    try:
        return token_parts(token)
    except ValueError:
        raise Refusal("SETUP_LINK_UNKNOWN", "This setup link could not be read") from None


def _existing_handle(db, person_id, rp_id):
    row = db.execute("SELECT user_handle FROM person_passkeys WHERE person_id=? AND rp_id=? LIMIT 1",
                     (person_id, rp_id)).fetchone()
    return row[0] if row is not None else None


def _same_account(db, link, rp_id, handle):
    known = _existing_handle(db, link["person_id"], rp_id)
    if known is not None and known != handle:
        raise Refusal("SETUP_CHALLENGE_CHANGED", "Start making the passkey again")


def _challenge(db, ident, link_id, origin, rp_id, now):
    row = db.execute("SELECT challenge,expires_ms,used_ms FROM person_challenges "
                     "WHERE id=? AND ceremony='setup' AND setup_link_id=? AND origin=? AND rp_id=?",
                     (ident, link_id, origin, rp_id)).fetchone()
    if row is None or row["used_ms"] is not None or row["expires_ms"] <= now:
        raise Refusal("SETUP_CHALLENGE_CHANGED", "Start making the passkey again")
    return row["challenge"]


def issue_setup_link(db, person_id, issuer_id, origin):
    configured_rp(origin)
    ident = secrets.token_urlsafe(18)
    secret = secrets.token_bytes(32)
    expires = _now_ms() + SETUP_LINK_AGE
    db.execute("INSERT INTO person_setup_links(id,secret_digest,person_id,created_by,expires_ms) VALUES (?,?,?,?,?)",
               (ident, hashlib.sha256(secret).digest(), person_id, issuer_id, expires))
    return {"setup_url": f"{origin}/setup#{ident}.{encoded(secret)}", "expires_ms": expires}


class PasskeySetup:
    def make_passkey_setup_link(self, person_id, issuer_id, origin):
        """Operator-only issuance, with the secret returned to the local terminal once."""
        _identifier(person_id, "person_id")
        configured_rp(origin)
        receipt = {}

        def issue(db):
            if self._actor(db, issuer_id)["kind"] != "human" or self._actor(db, person_id)["kind"] != "human":
                raise Refusal("PASSKEY_PERSON_REQUIRED", "Setup links are for people")
            receipt.update(issue_setup_link(db, person_id, issuer_id, origin))
            return True

        self._operator_write(issue, "issued", "setup link")
        return receipt

    def inspect_passkey_setup(self, token):
        ident, digest = _link_token(token)

        def inspect(db):
            link = _link(db, ident, digest, _now_ms())
            return {"person_name": link["name"], "expires_ms": link["expires_ms"]}

        return self._passkey_read(inspect)

    def begin_passkey_setup(self, token, origin):
        ident, digest = _link_token(token)
        rp_id = configured_rp(origin)
        nonce = secrets.token_bytes(32)

        def account(db):
            link = _link(db, ident, digest, _now_ms())
            known = _existing_handle(db, link["person_id"], rp_id)
            # A first handle is opaque and stable for this link, even across retries.
            handle = known or hmac.digest(digest, b"theseus passkey user handle\0" + rp_id.encode(), "sha256")
            return link["name"], link["expires_ms"], handle

        name, expires, handle = self._passkey_read(account)
        # The immutable challenge ID keeps the exact handle sent to the browser.
        challenge_id = f"{secrets.token_urlsafe(18)}.{encoded(handle)}"
        verified = verify_ceremony(self, "registration_options", origin, rp_id, nonce, user_handle=encoded(handle),
                                   user_name=name, user_display_name=name, rp_name="Theseus")

        def issue(db):
            now = _now_ms()
            link = _link(db, ident, digest, now)
            _same_account(db, link, rp_id, handle)
            db.execute("INSERT INTO person_challenges(id,challenge,ceremony,origin,rp_id,setup_link_id,expires_ms) "
                       "VALUES (?,?,'setup',?,?,?,?)",
                       (challenge_id, nonce, origin, rp_id, ident, min(link["expires_ms"], now + CHALLENGE_AGE)))
            return True

        self._operator_write(issue, "issued", "setup challenge")
        return {"challenge_id": challenge_id, "options": verified["options"],
                "person_name": name, "expires_ms": expires}

    def finish_passkey_setup(self, token, challenge_id, origin, credential):
        ident, digest = _link_token(token)
        rp_id = configured_rp(origin)
        try:
            if not isinstance(challenge_id, str) or len(challenge_id) > 111:
                raise ValueError("invalid challenge identity")
            random, _, encoded_handle = challenge_id.partition(".")
            decoded(random, 18, 18)
            handle = decoded(encoded_handle, 1, 64)
        except ValueError:
            raise Refusal("SETUP_CHALLENGE_CHANGED", "Start making the passkey again") from None

        def check(db):
            now = _now_ms()
            link = _link(db, ident, digest, now)
            _same_account(db, link, rp_id, handle)
            return link, _challenge(db, challenge_id, ident, origin, rp_id, now), now

        _, nonce, _ = self._passkey_read(check)
        verified = verify_ceremony(self, "verify_registration", origin, rp_id, nonce, credential=credential)
        try:
            cid = decoded(verified["credential_id"], 1, 1023)
            key = decoded(verified["public_key"], 1, 2048)
        except ValueError:
            raise Refusal("PASSKEY_CHECK_REFUSED", "The passkey check did not complete") from None
        count = verified["sign_count"]

        def enrol(db):
            link, current, now = check(db)
            if not hmac.compare_digest(current, nonce):
                raise Refusal("SETUP_CHALLENGE_CHANGED", "Start making the passkey again")
            if db.execute("SELECT 1 FROM person_passkeys WHERE credential_id=?", (cid,)).fetchone():
                raise Refusal("PASSKEY_ALREADY_ENROLLED", "This passkey is already enrolled")
            db.execute("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,seen_nonzero,rp_id,added_ms) "
                       "VALUES (?,?,?,?,?,?,?,?)", (cid, link["person_id"], handle, key, count, int(count > 0), rp_id, now))
            db.execute("UPDATE person_challenges SET used_ms=? WHERE id=?", (now, challenge_id))
            db.execute("UPDATE person_setup_links SET used_ms=? WHERE id=?", (now, ident))
            return link["person_id"]

        person_id = self._operator_write(enrol, "enrolled", "passkey")
        return {"enrolled": True, "person_id": person_id}
