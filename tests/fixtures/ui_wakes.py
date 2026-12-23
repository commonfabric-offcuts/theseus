"""Runner controls for the native wake notice checks."""

import os
import time
from unittest.mock import patch


def record_past_runner_exit(store):
    """Exercise the supervisor path with the five-minute notice delay elapsed."""
    ended_ms = int(time.time() * 1000) - 300_000
    with patch("aim_next.delivery._now_ms", return_value=ended_ms):
        return store.record_runner_exit(os.getpid(), -9)
