"""Generate public WebAuthn test transcripts in the isolated verifier environment."""

from __future__ import annotations

from base64 import urlsafe_b64decode, urlsafe_b64encode
import hashlib
import json
import sys

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, ed25519


HOST = "board.fixture.test"
ORIGIN = "https://" + HOST
CHALLENGE = bytes(range(32))
CREDENTIAL_ID = b"test-credential-id"
USER_HANDLE = b"fixture-person-handle"
PRESENT_AND_VERIFIED = 0x05
INCLUDES_CREDENTIAL = 0x40


def encoded(value):
    return urlsafe_b64encode(value).decode("ascii").rstrip("=")


def digest(data):
    return hashlib.sha256(data).digest()


def authenticator_data(host, flags, count):
    return digest(host.encode()) + bytes([flags]) + count.to_bytes(4, "big")


def client_data(kind, *, origin=ORIGIN, challenge=CHALLENGE, cross_origin=False):
    return json.dumps({"type": kind, "origin": origin, "challenge": encoded(challenge),
                       "crossOrigin": cross_origin}, separators=(",", ":")).encode("utf-8")


def credential(response, credential_id=CREDENTIAL_ID):
    ident = encoded(credential_id)
    return {"type": "public-key", "id": ident, "rawId": ident, "response": response,
            "clientExtensionResults": {}}


def registration(public_key, *, flags=PRESENT_AND_VERIFIED, host=HOST, attestation="none",
                 statement=None, origin=ORIGIN, challenge=CHALLENGE, attested_id=CREDENTIAL_ID,
                 cross_origin=False, trailing=b"", self_key=None, aaguid=bytes(16), extensions=b"", credential_id=CREDENTIAL_ID):
    data = authenticator_data(host, flags | INCLUDES_CREDENTIAL, 0)
    data += aaguid + len(attested_id).to_bytes(2, "big") + attested_id + public_key + extensions
    client = client_data("webauthn.create", origin=origin, challenge=challenge, cross_origin=cross_origin)
    if self_key is not None:
        signature = self_key.sign(data + digest(client), ec.ECDSA(hashes.SHA256()))
        statement = {"sig": signature, "alg": -7, **(statement or {})}
    attestation_object = cbor2.dumps({"fmt": attestation, "attStmt": statement or {}, "authData": data})
    return credential({"clientDataJSON": encoded(client), "attestationObject": encoded(attestation_object + trailing)}, credential_id)


def assertion(key, *, flags=PRESENT_AND_VERIFIED, host=HOST, origin=ORIGIN, challenge=CHALLENGE,
              cross_origin=False, user_handle=USER_HANDLE, count=7, extensions=b"", credential_id=CREDENTIAL_ID):
    data = authenticator_data(host, flags, count) + extensions
    client = client_data("webauthn.get", origin=origin, challenge=challenge, cross_origin=cross_origin)
    signed = data + digest(client)
    signature = key.sign(signed, ec.ECDSA(hashes.SHA256())) if isinstance(key, ec.EllipticCurvePrivateKey) else key.sign(signed)
    return credential({"clientDataJSON": encoded(client), "authenticatorData": encoded(data),
                       "signature": encoded(signature), "userHandle": None if user_handle is None else encoded(user_handle)}, credential_id)


def make_cases():
    ec_key = ec.generate_private_key(ec.SECP256R1())
    point = ec_key.public_key().public_numbers()
    coordinates = {1: 2, 3: -7, -1: 1, -2: point.x.to_bytes(32, "big"), -3: point.y.to_bytes(32, "big")}
    public_key = cbor2.dumps(coordinates)
    ed_key = ed25519.Ed25519PrivateKey.generate()
    ed_public = cbor2.dumps({1: 1, 3: -8, -1: 6, -2: ed_key.public_key().public_bytes_raw()})
    malformed_key = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: bytes(32), -3: bytes(32)})
    general = {
        "no-up": {"flags": 0x04}, "no-uv": {"flags": 0x01},
        "wrong-origin": {"origin": "https://elsewhere.fixture.test"},
        "wrong-challenge": {"challenge": bytes(32)}, "wrong-rp-hash": {"host": "fixture.test"},
        "cross-origin": {"cross_origin": True},
        "malformed-extensions": {"flags": 0x85, "extensions": cbor2.dumps(0)},
        "nontext-extension": {"flags": 0x85, "extensions": cbor2.dumps({1: False})},
    }
    registrations = {name: registration(public_key, **change) for name, change in general.items()}
    registrations.update({
        "valid": registration(public_key),
        "ed25519": registration(ed_public),
        "invalid-p256-point": registration(malformed_key),
        "noninteger-cose-alg": registration(cbor2.dumps(coordinates | {3: -7.0})),
        "extra-cose-label": registration(cbor2.dumps(coordinates | {2: b"unwanted"})),
        "nonempty-statement": registration(public_key, statement={"other": "test"}),
        "unknown-format": registration(public_key, attestation="unknown"),
        "wrong-attested-id": registration(public_key, attested_id=b"a-different-credential-id"),
        "trailing-cbor": registration(public_key, trailing=b"\x00"),
        "parent-host": registration(public_key, host="fixture.test"),
        "packed-self": registration(public_key, attestation="packed", self_key=ec_key),
        "packed-aaguid": registration(public_key, attestation="packed", self_key=ec_key, aaguid=b"fixture-aaguid!!"),
        "packed-x5c": registration(public_key, attestation="packed", self_key=ec_key, statement={"x5c": []}),
        "packed-signature": registration(public_key, attestation="packed", self_key=ec.generate_private_key(ec.SECP256R1())),
    })
    assertions = {name: assertion(ec_key, **change) for name, change in general.items()}
    assertions.update({
        "valid": assertion(ec_key),
        "zero-with-no-user-handle": assertion(ec_key, count=0, user_handle=None),
        "wrong-user-handle": assertion(ec_key, user_handle=b"some-other-person"),
        "wrong-signing-key": assertion(ec.generate_private_key(ec.SECP256R1())),
        "ed25519": assertion(ed_key),
        "parent-host": assertion(ec_key, host="fixture.test"),
    })
    return {"scope": {"origin": ORIGIN, "rp_id": HOST, "challenge": encoded(CHALLENGE)},
            "registration": registrations, "authentication": assertions, "public_key": encoded(public_key),
            "ed_public_key": encoded(ed_public), "credential_id": encoded(CREDENTIAL_ID), "user_handle": encoded(USER_HANDLE)}


def enrolment(scope):
    key_pair = (ec.derive_private_key(scope.get("key_number", 77), ec.SECP256R1()) if scope.get("paired")
                else ec.generate_private_key(ec.SECP256R1()))
    point = key_pair.public_key().public_numbers()
    key = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: point.x.to_bytes(32, "big"), -3: point.y.to_bytes(32, "big")})
    ident = scope["credential_id"].encode("ascii") if "credential_id" in scope else CREDENTIAL_ID
    return registration(key, origin=scope["origin"], host=scope["host"], challenge=urlsafe_b64decode(scope["challenge"] + "="),
                        attested_id=ident, credential_id=ident)


def signed_fixture(scope):
    key_pair = ec.derive_private_key(scope.get("key_number", 77), ec.SECP256R1())
    handle = scope["user_handle"]
    ident = scope["credential_id"].encode("ascii") if "credential_id" in scope else CREDENTIAL_ID
    return assertion(key_pair, origin=scope["origin"], host=scope["host"],
                     challenge=urlsafe_b64decode(scope["challenge"] + "="), credential_id=ident,
                     user_handle=urlsafe_b64decode(handle + "=" * (-len(handle) % 4)), count=scope.get("count", 7))


if __name__ == "__main__":
    mode = {"enrolment": enrolment, "assertion": signed_fixture}.get(sys.argv[1] if len(sys.argv) > 1 else "")
    print(json.dumps(mode(json.load(sys.stdin)) if mode else make_cases()))
