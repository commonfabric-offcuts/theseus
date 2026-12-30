from __future__ import annotations

"""Run the configured Signal script and keep its receipt across runner restarts."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
from typing import NamedTuple
from urllib.parse import urlsplit


OUTCOMES = {"sent", "not_sent", "unknown"}
DEFAULT_RECIPIENT = "tony"
SEND_TIMEOUT = 155
RECEIPT_TIMEOUT = SEND_TIMEOUT + 15


def _require_owned_file(info):
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError("Signal configuration must use an owned regular file")


class SenderSettings(NamedTuple):
    origin: str
    script: Path
    activated_ms: int
    revision: str
    ask_text: bool = True


def _read_configuration(db_path, instance_id):
    config = db_path.parent / "owner-signal.json"
    try:
        fd = os.open(config, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, encoding="utf-8") as source:
        info = os.fstat(source.fileno())
        _require_owned_file(info)
        value = json.load(source)
    fields = {"instance_id", "origin", "script"}
    if (type(value) is not dict or set(value) not in (fields, fields | {"recipients"})
            or value["instance_id"] != instance_id
            or not isinstance(value["origin"], str) or not isinstance(value["script"], str)):
        raise ValueError("Signal configuration does not match this instance")
    origin = urlsplit(value["origin"])
    if (origin.scheme != "https" or not origin.hostname or origin.path not in ("", "/")
            or origin.query or origin.fragment or origin.username is not None
            or origin.geturl() != value["origin"] or len(value["origin"]) > 160):
        raise ValueError("Signal needs the board's HTTPS origin")
    recipients = value.get("recipients", {})
    if not isinstance(recipients, dict):
        raise ValueError("Signal recipients must be keyed by person")
    return info, value, recipients


def _select_sender(configuration, instance_id, recipient):
    info, value, recipients = configuration
    if recipient in recipients:
        entry = recipients[recipient]
        if (not isinstance(entry, dict) or set(entry) != {"script", "ask_text"}
                or not isinstance(entry["script"], str) or type(entry["ask_text"]) is not bool):
            raise ValueError("Signal recipient needs a script and an ask_text boolean")
        script, ask_text = Path(entry["script"]), entry["ask_text"]
    elif recipient == DEFAULT_RECIPIENT:
        script, ask_text = Path(value["script"]), True
    else:
        return None
    if not script.is_absolute():
        raise ValueError("Signal needs an absolute script path")
    script_info = script.lstat()
    _require_owned_file(script_info)
    if not os.access(script, os.X_OK):
        raise ValueError("The configured Signal script is not executable")
    if "recipients" in value:
        # An edit to another recipient's settings must not age this queue or
        # invalidate an attempt that has already selected this script.
        activated_ms = max(script_info.st_ctime_ns, script_info.st_mtime_ns) // 1_000_000
        identity = (instance_id, recipient, value["origin"], str(script), ask_text,
                    script_info.st_dev, script_info.st_ino, script_info.st_ctime_ns, script_info.st_mtime_ns)
    else:
        activated_ms = max(info.st_ctime_ns, info.st_mtime_ns) // 1_000_000
        identity = (value["origin"], str(script), info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns)
    revision = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    return SenderSettings(value["origin"], script, activated_ms, revision, ask_text)


def sender_settings(db_path, instance_id, *, recipient=DEFAULT_RECIPIENT):
    if not isinstance(recipient, str) or not recipient:
        return None
    configuration = _read_configuration(db_path, instance_id)
    return _select_sender(configuration, instance_id, recipient) if configuration else None


def configured_senders(db_path, instance_id, recipients=None):
    configuration = _read_configuration(db_path, instance_id)
    senders = {}
    if configuration:
        if recipients is None:
            recipients = (DEFAULT_RECIPIENT, *configuration[2])
        for recipient in dict.fromkeys(recipients):
            if not recipient:
                continue
            try:
                sender = _select_sender(configuration, instance_id, recipient)
            except (OSError, ValueError):
                continue
            if sender is not None:
                senders[recipient] = sender
    return senders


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
    return outcome


def _cancel_unstarted(job):
    # A detached worker from an older runner may still be about to start.
    # Only the winner of the same filesystem fence may report "not sent".
    return _finish(job, "not_sent") if _claim_start(job) else None


class SignalTransport:
    def __init__(self, settings, spool, profile):
        self.settings, self.spool = settings, spool
        self.revisions = {DEFAULT_RECIPIENT: settings.revision} if settings else {}
        # Pin the binding already selected by the parent. A detached worker
        # never rereads a profile that could now point to a different store.
        self.worker_binding = (str(profile.db_path), profile.instance_id, json.dumps(profile.binding))
        self.processes = {}

    @classmethod
    def configured(cls, profile):
        senders = configured_senders(profile.db_path, profile.instance_id)
        if not senders:
            return None
        transport = cls(senders.get(DEFAULT_RECIPIENT), profile.db_path.parent / "owner-signal-outbox", profile)
        transport.revisions = {recipient: settings.revision for recipient, settings in senders.items()}
        return transport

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
        recipient = batch.get("recipient", DEFAULT_RECIPIENT)
        settings = self.settings
        if recipient != DEFAULT_RECIPIENT:
            try:
                settings = sender_settings(Path(self.worker_binding[0]), self.worker_binding[1], recipient=recipient)
            except (OSError, ValueError):
                settings = None
        if not batch.get("allow_start", True) or settings is None or batch.get("sender_revision") != settings.revision:
            return _cancel_unstarted(job)
        child = self.processes.get(job)
        if child is not None:
            if child.poll() is None:
                return None
            self.processes.pop(job, None)
            return _cancel_unstarted(job)
        try:
            self.processes[job] = subprocess.Popen(
                [sys.executable, "-I", "-B", str(Path(__file__).resolve()), str(job), str(settings.script),
                 settings.origin, settings.revision, *self.worker_binding, recipient],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError:
            return _cancel_unstarted(job)
        return None


def deliver(job, script, authorize):
    """Only a worker that authorizes the current source and takes the fence can send."""
    owned, body = authorize(lambda: _claim_start(job))
    if not owned:
        return
    if body is None:
        _finish(job, "not_sent")
        return
    outcome = "unknown"
    try:
        result = subprocess.run([str(script), body], stdin=subprocess.DEVNULL,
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


def _worker(job, script, origin, sender_revision, db_path, instance_id, binding, recipient=DEFAULT_RECIPIENT):
    from aim_next.store import Store, StoreError
    import sqlite3  # Store selects the guarded SQLite binding before this script uses it.

    def authorize(take_fence):
        store = Store(db_path, instance_id, expected_binding=json.loads(binding))
        batch, attempt = job.name.rsplit("-", 1)
        return store.authorize_owner_signal_start(batch, int(attempt), origin, script, sender_revision,
                                                  take_fence, recipient=recipient)

    try:
        deliver(job, script, authorize)
    except (OSError, StoreError, ValueError, sqlite3.Error):
        _cancel_unstarted(job)


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    _worker(Path(sys.argv[1]), Path(sys.argv[2]), *sys.argv[3:])
