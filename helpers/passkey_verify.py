"""One request on stdin, one reply on stdout, in the passkey environment."""

from __future__ import annotations

import json
import sys
from importlib.metadata import version


MAX_INPUT = 64 * 1024


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT or sys.version_info[:2] != (3, 13) or sys.prefix == sys.base_prefix:
            return 1
        request = json.loads(raw)
        if request != {"operation": "check"}:
            return 1
        from webauthn import verify_authentication_response, verify_registration_response
        if not callable(verify_authentication_response) or not callable(verify_registration_response):
            return 1
        reply = {"ok": True, "version": version("webauthn"), "python": [3, 13]}
        print(json.dumps(reply, separators=(",", ":")))
        return 0
    except Exception:
        # Standard output is the protocol. Never echo input or a traceback.
        return 1


if __name__ == "__main__":
    sys.exit(main())
