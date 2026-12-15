from __future__ import annotations

import json
import sys
import time


BUSY_BACKOFF = (3, 4, 5)


def _database_busy(result):
    if result.returncode != 75:
        return False
    lines = result.stdout.rstrip().splitlines()
    if not lines:
        return False
    try:
        # A CLI read can emit valid JSON rows before a later read fails.
        answer = json.loads(lines[-1])
    except ValueError:
        return False
    error = answer.get("error") if isinstance(answer, dict) else None
    return (isinstance(error, dict) and error.get("code") == "DATABASE_BUSY"
            and error.get("retryable") is True)


def retry_busy_read(read):
    """Repeat a read only after Core explicitly reports a retryable busy database."""
    result = read()
    for delay in BUSY_BACKOFF:
        if not _database_busy(result):
            break
        print(f"Core read returned DATABASE_BUSY, retrying in {delay}s", file=sys.stderr, flush=True)
        time.sleep(delay)
        result = read()
    return result
