from __future__ import annotations

"""Built-in-only process boundary for the isolated WebAuthn verifier."""

from functools import lru_cache
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import tempfile
from threading import Event, Lock, Thread
import time


HELPER_RELATIVE = Path("helpers/passkey_verify.py")
LOCK_RELATIVE = Path("helpers/passkey-requirements-macos-arm64.txt")
ROOT = Path(__file__).resolve().parents[1]
PIN = re.compile(r"webauthn==([0-9][A-Za-z0-9.+-]*) --hash=sha256:[0-9a-f]{64}")
MAX_BYTES = 64 * 1024
TIMEOUT = 3.0
HEALTH_PROBE_LOCK = Lock()
ENVIRONMENT_CHECK = """
import json, sys
from importlib.metadata import version
from webauthn import verify_authentication_response, verify_registration_response
if (sys.version_info[:2] != (3, 13) or sys.prefix == sys.base_prefix
        or not callable(verify_authentication_response) or not callable(verify_registration_response)):
    raise SystemExit(1)
print(json.dumps({'ok': True, 'version': version('webauthn'), 'python': [3, 13]}))
"""


class PasskeyHelperError(Exception):
    def __init__(self, status):
        super().__init__(status)
        self.status = status


def pinned_version(lock):
    versions = [match.group(1) for line in lock.splitlines() if (match := PIN.fullmatch(line))]
    if len(versions) != 1:
        raise PasskeyHelperError("invalid-pin")
    return versions[0]


def helper_python(db_path):
    return Path(db_path).parent / "passkey-helper" / "bin" / "python"


def _exchange(python, mode, data, timeout):
    deadline = time.monotonic() + timeout
    try:
        if not python.is_absolute() or not python.is_file():
            raise PasskeyHelperError("missing")
        # A file keeps input bounded without blocking on a child that writes before reading.
        with tempfile.TemporaryFile() as source:
            source.write(data)
            source.seek(0)
            with selectors.DefaultSelector() as ready, subprocess.Popen(
                [str(python), "-I", "-B", *mode], stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            ) as process:
                try:
                    answer = bytearray()
                    pipe = process.stdout.fileno()
                    ready.register(pipe, selectors.EVENT_READ)
                    while len(answer) <= MAX_BYTES:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or not ready.select(remaining):
                            raise PasskeyHelperError("timeout")
                        block = os.read(pipe, min(8192, MAX_BYTES + 1 - len(answer)))
                        if not block:
                            if process.wait(timeout=max(0, deadline - time.monotonic())):
                                raise PasskeyHelperError("unavailable")
                            return answer
                        answer.extend(block)
                    raise PasskeyHelperError("unavailable")
                finally:
                    if process.poll() is None:
                        process.kill()
    except subprocess.TimeoutExpired:
        raise PasskeyHelperError("timeout") from None
    except OSError:
        raise PasskeyHelperError("unavailable") from None


def run_ceremony(db_path, request):
    """Send a ceremony with Core's stored scope and return the helper's verified facts."""
    operation = request.get("operation") if isinstance(request, dict) else None
    if operation not in ("registration_options", "authentication_options", "verify_registration", "verify_authentication"):
        raise PasskeyHelperError("refused")
    try:
        lock = (ROOT / LOCK_RELATIVE).read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        raise PasskeyHelperError("invalid-pin") from None
    expected = pinned_version(lock)
    answer = call(helper_python(db_path), ROOT / HELPER_RELATIVE, expected, request)
    result = {key: value for key, value in answer.items() if key not in {"ok", "version", "python"}}
    if operation in ("registration_options", "authentication_options"):
        if set(result) != {"options"} or not isinstance(result["options"], dict) or not result["options"]:
            raise PasskeyHelperError("invalid-reply")
    else:
        strings = {"credential_id", "public_key"} if operation == "verify_registration" else {"credential_id"}
        count = result.get("sign_count")
        if (set(result) != strings | {"sign_count"} or any(not isinstance(result[key], str) or not result[key] for key in strings)
                or type(count) is not int or not 0 <= count <= 0xffffffff):
            raise PasskeyHelperError("invalid-reply")
    return result


def call(python, script, expected, request, timeout=TIMEOUT):
    script = Path(script)
    try:
        if not script.is_absolute() or not script.is_file():
            raise PasskeyHelperError("missing")
    except OSError:
        raise PasskeyHelperError("unavailable") from None
    try:
        data = json.dumps(request, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        raise PasskeyHelperError("refused") from None
    if len(data) > MAX_BYTES:
        raise PasskeyHelperError("refused")
    return _checked_answer(_exchange(Path(python), [str(script)], data, timeout), expected)


def _checked_answer(raw, expected):
    try:
        answer = json.loads(raw)
    except (ValueError, RecursionError):
        raise PasskeyHelperError("invalid-reply") from None
    if not isinstance(answer, dict) or answer.get("ok") is not True or answer.get("python") != [3, 13]:
        raise PasskeyHelperError("invalid-reply")
    if answer.get("version") != expected:
        raise PasskeyHelperError("wrong-version")
    return answer


def probe(python, script, lock):
    try:
        expected = pinned_version(lock)
        answer = call(python, script, expected, {"operation": "check"})
    except PasskeyHelperError as error:
        return {"status": error.status}
    return {"status": "ready", "version": answer["version"]}


def probe_environment(python, lock):
    try:
        expected = pinned_version(lock)
        payload = _exchange(Path(python), ["-c", ENVIRONMENT_CHECK], b"", TIMEOUT)
        answer = _checked_answer(payload, expected)
    except PasskeyHelperError as error:
        return {"status": error.status}
    return {"status": "ready", "version": answer["version"]}


@lru_cache(maxsize=16)
def _health_probe(db_path, interval):
    try:
        lock = (ROOT / LOCK_RELATIVE).read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return {"status": "invalid-pin"}
    return probe(helper_python(db_path), ROOT / HELPER_RELATIVE, lock)


def health(db_path):
    # Direct callers share a probe during this interval.
    with HEALTH_PROBE_LOCK:
        return dict(_health_probe(db_path, int(time.monotonic()) // 15))


class HealthProbe:
    """One host probe for both HTTP listeners, independent of request lanes."""

    interval = 300

    def __init__(self, db_path):
        self.path = db_path
        self.last = (None, None)
        self.stopped = Event()
        self.worker = Thread(target=self.run, name="passkey-health", daemon=True)
        self.worker.start()

    def run(self):
        while not self.stopped.is_set():
            next_check = time.monotonic() + self.interval
            result = health(self.path)
            self.last = ({**result, "checked_ms": int(time.time() * 1000)}, next_check)
            self.stopped.wait(max(0, next_check - time.monotonic()))

    def read(self):
        sample, next_check = self.last
        remaining = next_check - time.monotonic() if next_check is not None else 0
        # If the probe is in flight, ask the Health page to read again soon.
        refresh_ms = int(remaining * 1000) + 1 if remaining > 0 else 1000
        return (dict(sample) if sample is not None else None), refresh_ms

    def stop(self):
        self.stopped.set()
        self.worker.join(TIMEOUT + 1)
