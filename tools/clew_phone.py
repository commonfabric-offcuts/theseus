"""Local rehearsal of a two-tab phone typing test on a disposable board."""
from __future__ import annotations

import argparse
import hmac
import json
import os
from pathlib import Path
import secrets
import select
import signal
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
LIFETIME = 600
PAGE = b"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Typing check</title>
<style>
body { color-scheme:dark; background:#151719; color:#fafafa; font:18px/1.45 system-ui; max-width:32rem; margin:2rem auto; padding:0 1rem }
button { padding:.8rem 1rem; font:inherit; border-radius:.5rem; border:none }
</style>
<h1>Typing check</h1>
<p>Stay in Private Browsing. Open the test tab, tap the reply box and type the alphabet twice.
Use made-up letters only. Leave the reply unsent. Return here to see the result.</p>
<button disabled id="open">Open test tab</button>
<p role="status" id="status">Checking the link...</p>
<ol></ol><script type="module" src="/trial/timer.mjs"></script></html>"""


class Trial:
    def __init__(self, compare):
        self.compare = compare
        self.code = secrets.token_urlsafe(32)
        self.cookie = "__Host-clew-speed-" + secrets.token_hex(8)
        self.session = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.deadline = None

    def configure(self, server, board):
        from aim_next.server import RequestError
        from aim_next.people_http import COOKIE_NAME

        if server.server_address[0] != "127.0.0.1" or not board.instance.startswith("synthetic-"):
            raise ValueError("Use a new loopback fixture")
        if self.compare and not getattr(server, "clew_build", None):
            raise ValueError("Both pages must be present for comparison")
        trial = self
        script = Path(__file__).with_suffix(".mjs").read_bytes()
        self.deadline = time.monotonic() + LIFETIME

        class Preview(server.RequestHandlerClass):
            def check_trial(self, *, public=False):
                self._host()  # Keep the application's host and forwarding restrictions.
                tokens = []
                for header in self.headers.get_all("Cookie", []):
                    for part in header.split(";"):
                        name, _, value = part.strip().partition("=")
                        if name == COOKIE_NAME:
                            raise RequestError(403, "PRIVATE_REQUIRED", "Open a new private tab.")
                        if name == trial.cookie:
                            tokens.append(value)
                if time.monotonic() >= trial.deadline:
                    raise RequestError(403, "TRIAL_CLOSED", "This check has ended.")
                if not public and (len(tokens) != 1 or trial.code is not None or
                                   not hmac.compare_digest(tokens[0].encode(), trial.session.encode())):
                    raise RequestError(403, "TRIAL_REQUIRED", "Use the private test link.")

            def _get(self):
                self.check_trial(public=self.path in ("/trial/", "/trial/timer.mjs"))
                if self.path == "/trial/":
                    return self._send(200, PAGE, "text/html; charset=utf-8")
                if self.path == "/trial/timer.mjs":
                    return self._send(200, script, "text/javascript; charset=utf-8")
                return super()._get()

            def _post(self):
                self.check_trial(public=self.path == "/trial/start")
                if self.path != "/trial/start":
                    return super()._post()
                if self.headers.get_all("Origin", []) != [server.origin]:
                    raise RequestError(403, "ORIGIN_REFUSED", "Open the private link directly.")
                code = self._body(256).get("code")
                with trial.lock:
                    if not trial.code or not isinstance(code, str) or not hmac.compare_digest(
                            code.encode(), trial.code.encode()):
                        raise RequestError(403, "TRIAL_REQUIRED", "Use a fresh test link.")
                    trial.code = None
                self.response_cookie = (f"{trial.cookie}={trial.session}; Path=/; Secure; HttpOnly; "
                                        f"SameSite=Strict; Max-Age={max(0, int(trial.deadline - time.monotonic()))}")
                return self._json_response(200, {"compare": trial.compare})

        server.RequestHandlerClass = Preview


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--checkout", type=Path, default=ROOT)
    parser.add_argument("--shapes", type=Path)
    parser.add_argument("--compare", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    checkout = args.checkout.resolve(strict=True)
    if not (checkout / "aim_next/server.py").is_file():
        parser.error("Choose a source checkout")
    sys.path[:0] = [str(checkout), str(ROOT / "tests"), str(ROOT / "tools")]
    from clew_fixture import placeholders, running
    from clew_shapes import samples

    def stop(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    trial = Trial(args.compare)
    topics = samples(args.shapes, False) if args.shapes else placeholders()
    with running(checkout, args.scratch.resolve(strict=True), topics, configure=trial.configure) as (server, board):
        link = board.root / "private-link"
        with link.open("x") as output:
            output.write(server.origin + "/trial/#" + trial.code + "\n")
        print(json.dumps({"file": str(link), "pid": os.getpid(), "expires": int(time.time()) + LIFETIME,
                          "cookie": trial.cookie}), flush=True)
        select.select([sys.stdin], [], [], max(0, trial.deadline - time.monotonic()))


if __name__ == "__main__":
    main()
