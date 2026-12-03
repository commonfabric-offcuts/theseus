"""One request on stdin, one reply on stdout, in the passkey environment."""

from __future__ import annotations

import json
import re
import sys
from importlib.metadata import version
from io import BytesIO
from urllib.parse import urlsplit


MAX_INPUT = 64 * 1024
DNS_NAME = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")


def json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate JSON key")
    return result


def decode(value, minimum=1, maximum=MAX_INPUT):
    from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

    if not isinstance(value, str):
        raise ValueError("expected base64url string")
    data = base64url_to_bytes(value)
    if not minimum <= len(data) <= maximum or bytes_to_base64url(data) != value:
        raise ValueError("invalid base64url")
    return data


def ceremony_scope(request):
    origin = request["origin"]
    rp_id = request["rp_id"]
    if not isinstance(rp_id, str) or len(rp_id) > 253 or not DNS_NAME.fullmatch(rp_id):
        raise ValueError("invalid relying party ID")
    parsed = urlsplit(origin)
    host = rp_id if parsed.port in (None, 443) else f"{rp_id}:{parsed.port}"
    if parsed.hostname != rp_id or origin != f"https://{host}":
        raise ValueError("origin must use the full relying party host")
    return decode(request["challenge"], 32, 32), origin, rp_id


def options(request, challenge, rp_id):
    from webauthn import generate_authentication_options, generate_registration_options
    from webauthn.helpers import options_to_json_dict
    from webauthn.helpers.cose import COSEAlgorithmIdentifier
    from webauthn.helpers.structs import (AttestationConveyancePreference, AuthenticatorSelectionCriteria,
                                          PublicKeyCredentialDescriptor, ResidentKeyRequirement, UserVerificationRequirement)

    required = UserVerificationRequirement.REQUIRED
    if request["operation"] == "registration_options":
        for field in ("rp_name", "user_name", "user_display_name"):
            if not isinstance(request[field], str) or not request[field]:
                raise ValueError("expected display name")
        value = generate_registration_options(
            rp_id=rp_id,
            rp_name=request["rp_name"],
            user_id=decode(request["user_handle"], maximum=64),
            user_name=request["user_name"],
            user_display_name=request["user_display_name"],
            challenge=challenge,
            authenticator_selection=AuthenticatorSelectionCriteria(resident_key=ResidentKeyRequirement.REQUIRED,
                                                                 require_resident_key=True, user_verification=required),
            attestation=AttestationConveyancePreference.NONE,
            supported_pub_key_algs=[COSEAlgorithmIdentifier.ECDSA_SHA_256],
        )
    else:
        if not isinstance(request["credential_ids"], list):
            raise ValueError("expected a list of credential IDs")
        allowed = [PublicKeyCredentialDescriptor(id=decode(value, maximum=1023))
                   for value in request["credential_ids"]]
        if not allowed:
            raise ValueError("expected at least one credential")
        value = generate_authentication_options(rp_id=rp_id, challenge=challenge, allow_credentials=allowed,
                                                user_verification=required)
    return {"options": options_to_json_dict(value)}


def cbor_object(data):
    from cbor2 import CBORDecoder

    stream = BytesIO(data)
    value = CBORDecoder(stream, allow_duplicate_keys=False).decode()
    if not isinstance(value, dict) or stream.read(1):
        raise ValueError("expected one CBOR map")
    return value


def validate_es256(key):
    from webauthn.helpers.decode_credential_public_key import decode_credential_public_key
    from webauthn.helpers.decoded_public_key_to_cryptography import decoded_public_key_to_cryptography

    cose = cbor_object(key)
    if (set(cose) != {1, 3, -1, -2, -3} or any(type(label) is not int for label in cose)
            or any(type(cose[label]) is not int or cose[label] != expected for label, expected in ((1, 2), (3, -7), (-1, 1)))
            or not all(isinstance(cose[label], bytes) and len(cose[label]) == 32 for label in (-2, -3))):
        raise ValueError("expected an ES256 P-256 key")
    decoded_public_key_to_cryptography(decode_credential_public_key(key))


def authenticator_data(raw):
    from webauthn.helpers.parse_authenticator_data import parse_authenticator_data

    data = parse_authenticator_data(raw)
    if data.extensions is not None and not all(isinstance(key, str) for key in cbor_object(data.extensions)):
        raise ValueError("invalid authenticator extension identifiers")
    return data


def verify(request, challenge, origin, rp_id):
    from webauthn import verify_authentication_response, verify_registration_response
    from webauthn.helpers import bytes_to_base64url
    from webauthn.helpers.cose import COSEAlgorithmIdentifier
    from webauthn.helpers.structs import AttestationFormat

    credential = request["credential"]
    credential_id = decode(credential["rawId"], maximum=1023)
    response = credential["response"]
    client_data = json.loads(decode(response["clientDataJSON"]).decode("utf-8"), object_pairs_hook=json_object)
    decode(client_data["challenge"], 32, 32)
    if client_data.get("crossOrigin", False) is not False or "topOrigin" in client_data:
        raise ValueError("cross-origin ceremonies are unavailable")
    if request["operation"] == "verify_registration":
        attestation = cbor_object(decode(response["attestationObject"]))
        authenticator_data(attestation["authData"])
        fmt, statement = attestation.get("fmt"), attestation.get("attStmt")
        if fmt == AttestationFormat.PACKED:
            # The client may retain packed self-attestation when it identifies no authenticator model.
            if (not isinstance(statement, dict) or set(statement) != {"alg", "sig"}
                    or type(statement["alg"]) is not int or statement["alg"] != COSEAlgorithmIdentifier.ECDSA_SHA_256
                    or not isinstance(statement["sig"], bytes) or not statement["sig"]):
                raise ValueError("invalid packed self-attestation")
        elif fmt != AttestationFormat.NONE or statement != {}:
            raise ValueError("invalid none attestation")
        verified = verify_registration_response(
            credential=credential, expected_challenge=challenge, expected_rp_id=rp_id, expected_origin=origin,
            require_user_presence=True, require_user_verification=True,
            supported_pub_key_algs=[COSEAlgorithmIdentifier.ECDSA_SHA_256],
        )
        if verified.credential_id != credential_id:
            raise ValueError("attested credential ID does not match")
        if fmt == AttestationFormat.PACKED and verified.aaguid != "00000000-0000-0000-0000-000000000000":
            raise ValueError("packed self-attestation identifies an authenticator model")
        validate_es256(verified.credential_public_key)
        return {"credential_id": bytes_to_base64url(verified.credential_id),
                "public_key": bytes_to_base64url(verified.credential_public_key), "sign_count": verified.sign_count}

    if credential_id != decode(request["credential_id"], maximum=1023):
        raise ValueError("unexpected credential ID")
    expected_handle = decode(request["user_handle"], maximum=64)
    handle = response.get("userHandle")
    if handle is not None and decode(handle, maximum=64) != expected_handle:
        raise ValueError("unexpected user handle")
    if authenticator_data(decode(response["authenticatorData"])).flags.at:
        raise ValueError("attested credential data is invalid in an assertion")
    decode(response["signature"])
    public_key = decode(request["public_key"])
    validate_es256(public_key)
    # The caller applies its stored counter rule atomically after signature verification.
    verified = verify_authentication_response(
        credential=credential, expected_challenge=challenge, expected_rp_id=rp_id, expected_origin=origin,
        credential_public_key=public_key, credential_current_sign_count=0, require_user_verification=True,
    )
    return {"credential_id": bytes_to_base64url(verified.credential_id), "sign_count": verified.new_sign_count}


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT or sys.version_info[:2] != (3, 13) or sys.prefix == sys.base_prefix:
            return 1
        request = json.loads(raw.decode("utf-8"), object_pairs_hook=json_object)
        operation = request["operation"]
        if operation == "check" and request == {"operation": "check"}:
            from webauthn import verify_authentication_response, verify_registration_response
            if not callable(verify_authentication_response) or not callable(verify_registration_response):
                return 1
            result = {}
        elif operation in ("registration_options", "authentication_options"):
            challenge, _, rp_id = ceremony_scope(request)
            result = options(request, challenge, rp_id)
        elif operation in ("verify_registration", "verify_authentication"):
            result = verify(request, *ceremony_scope(request))
        else:
            return 1
        reply = {"ok": True, "version": version("webauthn"), "python": [3, 13]}
        reply.update(result)
        print(json.dumps(reply, separators=(",", ":")))
        return 0
    except Exception:
        # Standard output is the protocol. Never echo input or a traceback.
        return 1


if __name__ == "__main__":
    sys.exit(main())
