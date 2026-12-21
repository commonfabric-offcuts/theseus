from __future__ import annotations

"""Private fixture for the paired agent-card performance run."""

from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import sys
import threading
import time
from unittest.mock import patch


class Observations:
    def __init__(self):
        self.started_ns = None
        self.lanes = []
        self.write_locks = []
        self.busy_answers = 0
        self.lock = threading.Lock()

    def read_event(self, event):
        if self.started_ns is not None:
            self.lanes.append(event)

    def result(self):
        queued = {}
        waits = []
        outcomes = Counter()
        for event in self.lanes:
            ticket = event["request_id"]
            outcome = event["event"]
            if outcome == "queued":
                queued[ticket] = event["at"]
            if outcome in ("granted", "full", "expired", "withdrawn"):
                outcomes[outcome] += 1
                if ticket in queued:
                    waits.append({"class": event["read_class"], "outcome": outcome,
                                  "ms": (event["at"] - queued.pop(ticket)) * 1000})
        return dict(read_lanes=dict(outcomes=outcomes, waits=waits, pending=len(queued)),
                    sqlite=dict(write_lock_acquisitions=self.write_locks, database_busy_http=self.busy_answers))


def serve(checkout, recipe, root):
    sys.path[:0] = [str(checkout), str(recipe / "tests")]
    from aim_next import Store
    from aim_next import store as core
    from aim_next.server import create_server
    from fixtures.scale_1250 import open_seed

    store, ledger = open_seed(root)
    instance, binding, fixture = ledger["instance_id"], ledger["binding"], ledger["speed"]
    if len(fixture.get("agent_activity", {})) != 8:
        raise ValueError("Use the eight-agent fixture from item 501")
    authority = {key: binding[key] for key in ("authority_id", "authority_epoch")}
    # Each post also updates a roster member's last recorded act.
    writer = "scale-observer"
    work = next(row for row in ledger["messages"] if row["topic_id"] == writer + "-work")
    factory = lambda: Store(store.path, instance, expected_binding=binding, tools=root / "empty-tools")
    server = create_server(factory, instance, "reader", checkout / "web",
                           token="isolated-agent-card-speed", live=(store.path, (Path(binding["authority_path"]),)))
    if server.live_feed is None or server.read_admission is None:
        server.server_close()
        raise RuntimeError("The concurrent fixture needs live commit events and Core read lanes")
    observe = Observations()
    server.read_admission.observer = observe.read_event
    begin = core.WriteHold.begin
    count_busy = server.busy_answers.count

    def acquire(hold, db):
        started = time.monotonic_ns()
        acquired = False
        try:
            begin(hold, db)
            acquired = True
        finally:
            elapsed = (time.monotonic_ns() - started) / 1_000_000
            with observe.lock:
                if observe.started_ns is not None:
                    observe.write_locks.append({"ms": elapsed, "acquired": acquired})

    def busy(*, add=False):
        if add:
            with observe.lock:
                if observe.started_ns is not None:
                    observe.busy_answers += 1
        return count_busy(add=add)

    server.busy_answers.count = busy
    thread = threading.Thread(target=server.serve_forever)
    thumb_revision = 0
    sent = 0
    first_write = None

    def last_write():
        # Read the disposable fixture's recorded post, independent of how a
        # particular release divides roster and card data among responses.
        with closing(core._connect(store.path)[0]) as db:
            row = db.execute("SELECT recorded_ms FROM operations WHERE actor_id=? AND kind='message.post' "
                             "ORDER BY recorded_ms DESC LIMIT 1", (writer,)).fetchone()
        return row[0]

    def control(request):
        nonlocal thumb_revision, sent, first_write
        method = request["method"]
        if method == "ready":
            return dict(origin=server.origin, actor="reader", instance=instance, **fixture)
        if method == "begin":
            if observe.started_ns is not None:
                raise ValueError("The measurement already started")
            first_write = last_write()
            with server.read_admission.lock, observe.lock:
                observe.started_ns = time.monotonic_ns()
            return {}
        if method == "finish":
            with server.read_admission.lock, observe.lock:
                observe.started_ns = None
                result = observe.result()
            final_write = last_write()
            if final_write <= first_write:
                raise RuntimeError("The paced posts did not advance the fixture agent's recorded activity")
            return dict(result, observed_agent=dict(actor=writer, before_ms=first_write, after_ms=final_write))
        if method != "commit" or observe.started_ns is None:
            raise ValueError("A traffic commit needs an active measurement")
        sent += 1
        posting = request["post"]
        kind = "message.post" if posting else "message.thumb"
        target = {"topic_id": work["topic_id"]} if posting else {"message_id": fixture["resident"]}
        args = {"body": "Concurrent benchmark post %d" % sent, "reply_to": work["id"], "addressees": [],
                "exchange": "Team activity",
                "reply_without_quote": "The synthetic writer is exercising Team activity under load"}
        expected = {"authority": authority}
        if not posting:
            args = {"thumbed": thumb_revision % 2 == 0}
            expected["thumb_revision"] = thumb_revision
        started = time.monotonic_ns()
        receipt = store.command(writer if posting else "reader", dict(
            v=1, instance_id=instance, operation_id="agent-card-speed-%03d" % sent, kind=kind,
            target=target, expected=expected, args=args))
        elapsed = (time.monotonic_ns() - started) / 1_000_000
        if receipt.get("status") != "committed" or not receipt.get("recorded"):
            raise RuntimeError("Traffic commit %d was not recorded: %s" % (sent, receipt.get("error")))
        if not posting:
            thumb_revision = receipt["result"]["thumb_revision"]
        return dict(kind=kind, duration_ms=elapsed)

    thread.start()
    try:
        with patch.object(core.WriteHold, "begin", acquire):
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    response = {"answer": control(request)}
                except Exception as error:
                    response = {"failure": str(error)}
                print(json.dumps(dict(response, id=request["id"])), flush=True)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    serve(*(Path(value).resolve(strict=True) for value in sys.argv[1:]))
