from __future__ import annotations

"""Run the configured Signal script and keep its receipt across runner restarts."""

import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit


OUTCOMES = {"sent", "not_sent", "unknown"}
SEND_TIMEOUT = 155
RECEIPT_TIMEOUT = SEND_TIMEOUT + 15


def _owned_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError("Signal configuration must use an owned regular file")
    return path


def _atomic(path, words):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(words)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _claim_start(job):
    """The worker and anyone proving it never started contend for one fence."""
    try:
        fd = os.open(job / "started", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w") as marker:
        marker.write(str(time.time()))
        marker.flush()
        os.fsync(marker.fileno())
    return True


def _finish(job, outcome):
    _atomic(job / "receipt", outcome + "\n")
    (job / "request").unlink(missing_ok=True)
    return outcome


def _cancel_unstarted(job):
    # A detached worker from an older runner may still be about to start.
    # Only the winner of the same filesystem fence may report "not sent".
    return _finish(job, "not_sent") if _claim_start(job) else None


class SignalTransport:
    def __init__(self, origin, script, spool):
        self.origin, self.script, self.spool = origin, script, spool
        self.processes = {}

    @classmethod
    def configured(cls, profile):
        instance = profile.db_path.parent
        try:
            config = _owned_file(instance / "owner-signal.json")
        except FileNotFoundError:
            return None
        value = json.loads(config.read_text())
        if (type(value) is not dict or set(value) != {"instance_id", "origin", "script"}
                or value["instance_id"] != profile.instance_id
                or not isinstance(value["origin"], str) or not isinstance(value["script"], str)):
            raise ValueError("Signal configuration does not match this instance")
        origin = urlsplit(value["origin"])
        if (origin.scheme != "https" or not origin.hostname or origin.path not in ("", "/")
                or origin.query or origin.fragment or origin.username is not None
                or origin.geturl() != value["origin"] or len(value["origin"]) > 160):
            raise ValueError("Signal needs the board's HTTPS origin")
        script = Path(value["script"])
        if not script.is_absolute():
            raise ValueError("Signal needs an absolute script path")
        _owned_file(script)
        if not os.access(script, os.X_OK):
            raise ValueError("The configured Signal script is not executable")
        return cls(value["origin"], script, instance / "owner-signal-outbox")

    def advance(self, batch, now_ms):
        """Return a durable outcome or let the runner check again shortly."""
        for job, child in list(self.processes.items()):
            if child.poll() is not None and (job / "receipt").exists():
                self.processes.pop(job)
        self.spool.mkdir(mode=0o700, exist_ok=True)
        job = self.spool / f"{batch['id']}-{batch['attempt']}"
        job.mkdir(mode=0o700, exist_ok=True)
        receipt = job / "receipt"
        if receipt.exists():
            outcome = receipt.read_text().strip()
            return outcome if outcome in OUTCOMES else "unknown"
        started = job / "started"
        if started.exists():
            # The old runner or its worker may still be alive. A successful
            # delivery without a durable receipt cannot be retried safely.
            age = now_ms / 1000 - started.stat().st_mtime
            return "unknown" if age >= RECEIPT_TIMEOUT else None
        if not batch.get("allow_start", True):
            return _cancel_unstarted(job)
        child = self.processes.get(job)
        if child is not None:
            if child.poll() is None:
                return None
            self.processes.pop(job, None)
            return _cancel_unstarted(job)
        body = job / "request"
        if body.exists():
            if body.read_text() != batch["body"]:
                return "unknown"
        else:
            _atomic(body, batch["body"])
        try:
            self.processes[job] = subprocess.Popen(
                [sys.executable, "-I", "-B", str(Path(__file__).resolve()), str(job), str(self.script)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError:
            return _cancel_unstarted(job)
        return None


def deliver(job, script):
    """The detached worker owns one attempt, even if two runners start it."""
    if not _claim_start(job):
        return
    outcome = "unknown"
    try:
        result = subprocess.run([str(script), (job / "request").read_text()], stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=SEND_TIMEOUT)
        if result.returncode == 0 and re.search(r"^sent: .+ applied\s*$", result.stdout, re.M):
            outcome = "sent"
        elif result.returncode == 2:
            outcome = "not_sent"
        elif result.returncode == 1:
            refusal = re.search(r"^not sent \(signal-cli exit (\d+)\):", result.stderr, re.M)
            if refusal and int(refusal[1]) < 128:
                outcome = "not_sent"
    except OSError:
        outcome = "not_sent"
    except (subprocess.TimeoutExpired, UnicodeError):
        pass
    _finish(job, outcome)


if __name__ == "__main__":
    deliver(Path(sys.argv[1]), Path(sys.argv[2]))
