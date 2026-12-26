"""Private background writers on the rehearsal's artificial topics only."""
from __future__ import annotations

from contextlib import contextmanager
from threading import Event, Thread
import time

from tools.walkthrough_fixture import AWAY, FILED, WRITER, require
from tools.walkthrough_metrics import ms


@contextmanager
def traffic(factory, enabled):
    """Two independent streams at the replay cadence. Never write a real card."""
    stop = Event()
    counts, threads, results = {}, [], []
    if not enabled:
        yield counts
        return

    def save(topic, initial):
        cpu = time.thread_time_ns()
        store = factory()
        pin = {k: store.binding[k] for k in ("authority_id", "authority_epoch")}
        revision = busy = attempt = 0
        tick = time.monotonic() + initial
        while not stop.wait(max(0, tick - time.monotonic())):
            key = "load-" + topic
            request = dict(v=1, kind="draft.save", instance_id=store.instance_id,
                           operation_id=key + "-" + str(attempt), target={"draft_id": key},
                           args=dict(topic_id=topic, source_ref=dict(kind="topic", id=topic),
                                     body="Background input " + str(attempt), generation="trial", quotes=[],
                                     attachments=[], addressees=[]),
                           expected=dict(authority=pin, draft_revision=revision))
            receipt = store.command(WRITER, request)
            if receipt.get("status") == "committed":
                revision = receipt["result"]["draft_revision"]
            elif receipt.get("error", {}).get("code") == "DATABASE_BUSY" and not receipt.get("recorded"):
                busy += 1
            else:
                return
            attempt += 1
            tick = max(time.monotonic(), tick + 0.4)
        results.append((revision, busy, time.thread_time_ns() - cpu))

    try:
        for index, topic in enumerate((AWAY, FILED)):
            thread = Thread(target=save, args=(topic, index * 0.012))
            thread.start()
            threads.append(thread)
        yield counts
    finally:
        stop.set()
        for thread in threads:
            thread.join()
    require(len(results) == 2 and all(n > 0 for n, _, _ in results))
    writes, busy, cpu = map(sum, zip(*results))
    counts.update(write_count=writes, busy_count=busy, writer_cpu_ms=ms(cpu))
