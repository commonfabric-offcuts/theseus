from __future__ import annotations

"""One bounded, read-only GitHub request at a time, outside the Core lease writes."""

import json
import shutil
import subprocess
import tempfile

from .checks_watch import CONCLUSIONS


REQUEST_SECONDS = 10


def result(watch, raw):
    # Only the verified identity and the fixed conclusion vocabulary can
    # reach a hosted prompt. No job text or diagnostic output is forwarded.
    try:
        value = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    if (not isinstance(value, dict) or type(value.get("id")) is not int
            or value["id"] != watch["run_id"] or value.get("head_sha") != watch["head"]
            or (watch["kind"] == "workflow" and
                (type(value.get("run_attempt")) is not int or value["run_attempt"] != watch["run_attempt"]))
            or value.get("status") != "completed"):
        return None
    conclusion = value.get("conclusion")
    if conclusion in CONCLUSIONS:
        return conclusion
    # A skipped or neutral check cannot admit a release.
    if conclusion in ("action_required", "neutral", "skipped", "stale", "startup_failure"):
        return "failure"
    return None


class Poll:
    """Advance from the effects loop without blocking a hosted dispatch or renewal."""

    def __init__(self, watch, now, wall):
        self.watch = watch
        self.process = self.output = self.conclusion = None
        self.stop_at = now + REQUEST_SECONDS
        self.next_at = now
        if wall >= watch["deadline_ms"]:
            return
        path = "actions/runs" if watch["kind"] == "workflow" else "check-runs"
        endpoint = f"repos/{watch['repo']}/{path}/{watch['run_id']}"
        if watch["kind"] == "workflow":
            endpoint += f"/attempts/{watch['run_attempt']}"
        try:
            self.output = tempfile.TemporaryFile()
            self.process = subprocess.Popen(
                [shutil.which("gh") or "/opt/homebrew/bin/gh", "api", "--hostname", "github.com",
                 endpoint, "--jq", "{id,head_sha,status,conclusion,run_attempt}"],
                stdin=subprocess.DEVNULL, stdout=self.output, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            self.close()

    def finished(self, now, wall):
        # A missing client, failed request or malformed response is retryable.
        # Core owns the overall deadline even if GitHub never answers.
        if self.process is None:
            return True
        try:
            code = self.process.poll()
            if code is None and now < self.stop_at and wall < self.watch["deadline_ms"]:
                self.next_at = min(now + 1, self.stop_at)
                return False
            if code == 0:
                self.output.seek(0)
                self.conclusion = result(self.watch, self.output.read(2048))
        except (OSError, subprocess.SubprocessError):
            self.conclusion = None
        self.close()
        return True

    def close(self):
        try:
            if self.process is not None and self.process.poll() is None:
                self.process.kill()
                self.process.wait(timeout=1)
        except (OSError, subprocess.SubprocessError):
            pass
        finally:
            self.process = None
            if self.output is not None:
                try:
                    self.output.close()
                except OSError:
                    pass
                self.output = None
