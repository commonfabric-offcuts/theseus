"""Temporary databases whose LiveFeed workers can outlive server_close()."""
from __future__ import annotations

from shutil import rmtree
import tempfile
import threading
from time import monotonic


class LiveFeedDirectory:
    def __init__(self):
        # A TemporaryDirectory finalizer could race a worker after a failed join.
        self.name = tempfile.mkdtemp(prefix="aim-next-live-")
        self._feeds = []
        self._removed = False

    def remember(self, feed):
        # Restarts can replace a detached reader with another feed or no watch.
        if feed is not None and all(other is not feed for other in self._feeds):
            self._feeds.append(feed)

    def cleanup(self):
        """Run last, after clients, held locks and server owners have been released."""
        if self._removed:
            return
        if any(feed.thread is threading.current_thread() for feed in self._feeds):
            raise AssertionError(f"LiveFeed worker cannot remove {self.name}")

        # Keep the wait and deletion together. unittest continues running other
        # cleanups after a failure, even if the server never stopped its feed.
        deadline = monotonic() + 5
        errors = []
        for generation, feed in enumerate(self._feeds, 1):
            if not feed.stopped:
                errors.append(f"feed {generation} was not stopped")
                continue
            feed.thread.join(max(0, deadline - monotonic()))
            if feed.thread.is_alive():
                errors.append(f"feed {generation} still running after join")
        if errors:
            raise AssertionError(f"Retained {self.name}: " + ", ".join(errors))
        rmtree(self.name)
        self._removed = True
        self._feeds.clear()
