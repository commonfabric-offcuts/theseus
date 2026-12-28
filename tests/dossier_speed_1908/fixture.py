"""Serve one disposable, rebound copy of the synthetic dossier benchmark."""

from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import sys
import threading
from time import perf_counter_ns

TOPICS = ["t-" + key * 32 for key in "bc"]
STRESS = "t-" + "d" * 32
SHAPE = (7, 15, 60, 7, 15, 60, 7, 60)
HISTORY = 256
OPEN_DOSSIERS = 723
TOGGLE_DOSSIERS = 50


def toggle_board(posts):
    short = [p for p in posts if p["topic_id"] == STRESS]
    roots = [p["id"] for p in short if not p["reply_to"]]
    replies = [p for p in short if p["reply_to"]]
    if (len(roots) != TOGGLE_DOSSIERS or [p["reply_to"] for p in replies] != roots
            or len({p["id"] for p in short}) != 2 * TOGGLE_DOSSIERS):
        raise ValueError("Expected one distinct reply per short dossier")
    return dict(topic=STRESS, roots=roots, replies={p["reply_to"]: p["id"] for p in replies})


def preferences(posts, length, mode, limit):
    # One boundary per real post. Same-sequence changes would coalesce.
    other = "chat" if mode == "cards" else "cards"
    history = [{"after_seq": row["seq"], "view": mode if i % 2 else other}
               for i, row in enumerate(posts[:length])]
    if length not in (0, HISTORY) or len({h["after_seq"] for h in history}) != length:
        raise ValueError("Invalid default history")
    return {"revision": length + 1, "initial": mode, "view": mode, "count": limit, "history": history}


def resolve(db, key, roots):
    actual = json.loads(db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()[0])
    # Charge the same boundary lookup as the real opening on the pre-Chat build.
    history = actual["history"]

    def view(seq):
        lo, hi = 0, len(history)
        while lo < hi:
            mid = (lo + hi) // 2
            if history[mid]["after_seq"] < seq:
                lo = mid + 1
            else:
                hi = mid
        return history[lo - 1]["view"] if lo else actual["initial"]
    return actual, [view(seq) for seq in roots]


def install_defaults(db, topic, posts, length, mode, limit, boundary=False):
    # Mirror the Chat reader/topic key and codec. The synthetic reader has no reserved characters.
    prefs = preferences(posts, length, mode, limit)
    roots = [p for p in posts if not p["reply_to"]][-8:]
    expected = [mode] * 8
    if boundary:
        # The change takes effect strictly after this root, even if its
        # latest reply is newer than every other root.
        prefs["history"][-1]["after_seq"] = roots[0]["seq"]
        expected[0] = "cards"
        if mode != "chat" or length != HISTORY or posts[-1]["reply_to"] != roots[0]["id"]:
            raise ValueError("Invalid default boundary fixture")
    key = "dossier-defaults:reader:" + topic
    encoded = json.dumps(prefs, separators=(",", ":"))
    with db:
        db.execute("INSERT INTO metadata(key,value) VALUES(?,?)", (key, encoded))
    start = perf_counter_ns()
    actual, resolved = resolve(db, key, [p["seq"] for p in roots])
    elapsed = perf_counter_ns() - start
    if prefs != actual or resolved != expected:
        raise ValueError("Defaults did not resolve on the first page")
    return dict(changes=length, bytes=len(encoded.encode()), lookup_decode_resolve_ns=elapsed,
                last_boundary=prefs["history"][-1]["after_seq"] if length else None,
                views=dict(zip((p["id"] for p in roots), expected)))


def build_seed(Seed, seed, count, exercise):
    class OpenBoard(Seed):
        def populate(self):
            self.command("workspace.create", {"id": "w", "title": "Workshop", "team": ["reader", "worker"]})
            for topic in TOPICS:
                boundary = exercise == "boundary" and topic == TOPICS[0]
                middle = exercise == "middle" and topic == TOPICS[0]
                primer = self.topic(topic)
                if topic == TOPICS[0]:
                    self.first = primer
                for n in range(1, HISTORY):
                    self.post(topic, "Older note %d." % n, primer)
                # One primer plus the last eight roots, which must stay on page one.
                for i in range(count - 1 - len(SHAPE)):
                    self.post(topic, "Background dossier %d." % i)
                for index, depth in enumerate(SHAPE):
                    mid = self.post(topic, "Discuss delivery %d." % index)
                    if index == 0:
                        first_root = mid
                    for n in range(1, depth + 1):
                        if boundary and index == 0 and n == depth:
                            continue
                        # The reader wrote the penultimate reply and someone
                        # else the newest. Both survive importantOpenMessages.
                        reply = self.post(topic, "Reply %d of %d." % (n, depth), mid,
                                          actor="reader" if (depth - n) % 3 == 1 else "owner")
                        if middle and index == 5 and n == 30:
                            middle_reply = reply
                    self.command("stack.level", {"level": "open"}, {"message_id": mid},
                                 {"level_revision": 0}, actor="reader")
                if boundary:
                    self.post(topic, "Late reply 7 of 7.", first_root)
                self.command("topic.read_through", {"seq": self.ledger[-1]["seq"]}, {"topic_id": topic}, actor="reader")
                if middle:
                    # Use a real out-of-band attention row, never insert a DOM bubble.
                    self.command("message.mark", {"marked": True}, {"message_id": middle_reply},
                                 {"mark_revision": 0}, actor="reader")
            for i in range(TOGGLE_DOSSIERS):
                mid = self.topic(STRESS) if i == 0 else self.post(STRESS, "Short dossier %d." % i)
                self.post(STRESS, "One short answer.", mid)
                self.command("stack.level", {"level": "open"}, {"message_id": mid},
                             {"level_revision": 0}, actor="reader")
            self.command("topic.read_through", {"seq": self.ledger[-1]["seq"]}, {"topic_id": STRESS}, actor="reader")
            self.count = len(self.ledger)
            self.dossiers = count * len(TOPICS) + TOGGLE_DOSSIERS

    return OpenBoard(seed)


def main():
    checkout, seed, root = [Path(arg).resolve() for arg in sys.argv[1:4]]
    count, length, limit = map(int, sys.argv[4:7])
    mode, adapter, exercise = sys.argv[7:10]
    sys.path[:0] = [str(checkout), str(Path(__file__).resolve().parents[1])]
    # Select the archived native runtime before any sqlite3 import.
    from aim_next import Store
    from aim_next.server import create_server
    from fixtures.scale_1250 import Seed, copy_seed
    from aim_next.sqlite_runtime import sqlite3

    if not seed.exists():
        build_seed(Seed, seed, count, exercise)
    path, ledger = copy_seed(seed, root)
    boards = {}
    with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True)) as db:
        for topic in TOPICS:
            posts = [p for p in ledger["messages"] if p["topic_id"] == topic]
            roots = [p["id"] for p in posts if not p["reply_to"]]
            replies = {mid: [p["id"] for p in posts if p["reply_to"] == mid] for mid in roots[-8:]}
            if len(roots) != count or tuple(map(len, replies.values())) != SHAPE:
                raise ValueError("Wrong seed geometry")
            defaults = install_defaults(db, topic, posts, length, mode, limit,
                                        boundary=exercise == "boundary" and topic == TOPICS[0])
            boards[topic] = dict(roots=roots, replies=replies, messages=len(posts), defaults=defaults)
    stress = toggle_board(ledger["messages"])
    instance = ledger["instance_id"]

    class ModelStore(Store):
        # In controls only, charge the proposed single read and decode to the
        # real opening transaction. Never change its payload or stand in for Chat.
        def _view_topic_opening(self, db, actor, args):
            answer = super()._view_topic_opening(db, actor, args)
            topic, page = args["topic_id"], answer["feed"]
            if topic == STRESS:
                return answer
            seqs = {item["id"]: item["seq"] for item in page["items"]}
            prefs, views = resolve(db, "dossier-defaults:" + actor + ":" + topic,
                                   [seqs[d["root_id"]] for d in page["dossiers"]])
            if prefs["count"] != limit or views != [mode] * 8:
                raise ValueError("Modeled preference read did not cover all eight roots")
            return answer

    board_store = ModelStore if adapter == "model" else Store
    server = create_server(lambda: board_store(path, instance, expected_binding=ledger["binding"], tools=root / "empty-tools"),
                           instance, "reader", checkout / "web", live=(path, (root / "control/authority.json",)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        if not server.build.startup_modules:
            raise ValueError("Expected the archived startup bundle")
        print(json.dumps(dict(origin=server.origin, build=server.build.stamp, boards=boards, stress=stress)), flush=True)
        sys.stdin.buffer.read()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        if thread.is_alive():
            raise RuntimeError("Dossier fixture did not close")


if __name__ == "__main__":
    main()
