"""Supervised typing on a temporary synthetic people listener. No application edits."""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import select
import signal
import sqlite3
import sys
from tempfile import TemporaryDirectory
import threading
import time
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PHONE_PORT = 61616


def window_origin(origin):
    from aim_next.server import tailnet_authority

    authority = tailnet_authority(origin)
    if not authority or not authority.endswith(":5194"):
        raise ValueError("Use the agreed private HTTPS origin on port 5194")
    return origin


def install_reader(people, trial, board, session):
    from aim_next.people_http import COOKIE_NAME
    from aim_next.server import RequestError

    # The browser only sees the per-run trial cookie. Keep the actual
    # fixture session in memory on the server and never accept it on the wire.
    trial.configure(people, board)
    preview = people.RequestHandlerClass

    class PhoneReader(preview):
        def check_trial(self, *, public=False):
            self._check_people_origin(write=self.command == "POST")
            super().check_trial(public=public)
            path = unquote(urlsplit(self.path).path)
            if path == "/setup" or (self.command == "POST" and path not in (
                    "/trial/start", "/api/view", "/api/media/read", "/api/command")):
                raise RequestError(403, "TRIAL_ONLY", "Only the typing trial is available.")

        def send_header(self, keyword, value):
            # Other apps on the same hostname share the browser's cookie jar.
            if keyword.lower() == "set-cookie" and not (
                    self.path == "/trial/start" and value.startswith(trial.cookie + "=")):
                return
            return super().send_header(keyword, value)

        def _authenticate_person(self, *args, **kwargs):
            # Verify the gate even if a future handler dispatches directly here.
            self.check_trial()
            original = self.headers
            try:
                self.headers = original.__class__()
                self.headers["Cookie"] = f"{COOKIE_NAME}={session}"
                return super()._authenticate_person(*args, **kwargs)
            finally:
                self.headers = original

        def _body(self, limit=None):
            body = super()._body(limit)
            if urlsplit(self.path).path == "/api/command" and body.get("kind") not in (
                    "draft.save", "topic.read_through", "performance.record"):
                raise RequestError(403, "TRIAL_ONLY", "Leave this draft unsent.")
            return body

    people.RequestHandlerClass = PhoneReader


@contextmanager
def phone_board(checkout, scratch, topics, origin, *, window=False):
    from aim_next.passkey_setup import encoded
    from aim_next.profile import Profile
    from aim_next.server import ProfileStores, create_people_listener, create_server
    from clew_fixture import seed_board
    from clew_phone import LIFETIME, Trial

    window_origin(origin)
    with TemporaryDirectory(prefix="phone-", dir=scratch) as private:
        root = Path(private)
        board = seed_board(root, topics)
        # Same signed-in synthetic reader fixture as people_passkeys_358.
        # Only this freshly created board is eligible. No existing database
        # argument, bootstrap identity, real credential or device enrollment.
        if board.path != root / "board.sqlite3" or not board.instance.startswith("synthetic-"):
            raise ValueError("Expected a disposable board")
        ident = encoded(secrets.token_bytes(18))
        secret, key = secrets.token_bytes(32), secrets.token_bytes(32)
        deadline = time.monotonic() + LIFETIME
        now = int(time.time() * 1000)
        with closing(sqlite3.connect(board.path)) as db, db:
            db.execute("INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,"
                       "sign_count,seen_nonzero,rp_id,added_ms) VALUES (?,'reader',?,?,0,0,?,?)",
                       (key, key, key, urlsplit(origin).hostname, now))
            db.execute("INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,"
                       "authority_epoch,created_ms,last_used_ms,expires_ms) VALUES (?,?,'reader',?,?,?,?,?,?)",
                       (ident, sha256(secret).digest(), key, board.binding["authority_id"],
                        board.binding["authority_epoch"], now, now, now + 1000 * LIFETIME))

        # The factory owns the shared read pool and live feed. Never accept on
        # its established-actor socket. Both rehearsal ports exclude the relay.
        profile = Profile(board.instance, "owner", board.path, **board.binding)
        with create_server(ProfileStores(profile), board.instance, "owner", checkout / "web",
                           port=35000 + secrets.randbelow(10000),
                           live=(board.path, (Path(board.binding["authority_path"]),))) as local:
            local.socket.close()
            compare = getattr(local, "clew_build", None) is not None
            if not local.live_feed or (window and not compare):
                raise ValueError("A phone window needs a live feed and both pages")
            trial = Trial(compare)
            port = PHONE_PORT if window else 45000 + secrets.randbelow(10000)
            people = create_people_listener(local, port, origin)
            install_reader(people, trial, board, ident + "." + encoded(secret))
            trial.deadline = min(trial.deadline, deadline)
            link = root / "private-link"
            with os.fdopen(os.open(link, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as output:
                output.write(origin + "/trial/#" + trial.code + "\n")
            yield people, trial, link


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--checkout", type=Path, required=True)
    parser.add_argument("--shapes", type=Path, required=True)
    parser.add_argument("--phone-window", required=True, metavar="AGREED_HTTPS_ORIGIN")
    args = parser.parse_args()
    os.umask(0o077)
    checkout = args.checkout.resolve(strict=True)
    if not (checkout / "aim_next/server.py").is_file():
        parser.error("Choose the combined feed checkout")
    sys.path[:0] = [str(checkout), str(ROOT / "tests"), str(ROOT / "tools")]
    from clew_shapes import samples

    def stop(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    with phone_board(checkout, args.scratch.resolve(strict=True), samples(args.shapes, False),
                     args.phone_window, window=True) as (people, trial, link):
        worker = threading.Thread(target=people.serve_forever, args=(.05,), daemon=True)
        worker.start()
        try:
            remaining = max(0, trial.deadline - time.monotonic())
            print(json.dumps({"pid": os.getpid(), "file": str(link), "cookie": trial.cookie,
                              "expires": int(time.time() + remaining)}), flush=True)
            select.select([sys.stdin], [], [], remaining)
        finally:
            people.shutdown()
            worker.join()


if __name__ == "__main__":
    main()
