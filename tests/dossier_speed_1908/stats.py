"""Fail closed on incomplete trials before calculating any paired medians."""

from __future__ import annotations

from collections import Counter
from statistics import median

from aim_next import topic_open_timing
from dossier_speed_1908.fixture import SHAPE, TOPICS
from dossier_speed_1908.support import require, valid

ENDPOINTS = ("first_card_ms", "ready_ms")
ROUTES = ("cold", "switch")


def newest(painted, replies, count):
    need = replies[-count:]
    require(len(set(painted)) == len(painted) and set(painted) <= set(replies)
            and [mid for mid in painted if mid in need] == need, "missing, duplicate or unordered newest replies")
    return [mid for mid in painted if mid not in need]


def opening_order(wire, replies):
    # A correct DOM can hide a reordered preview on the wire.
    received = set(wire)
    require(len(wire) == len(received) and received <= set(replies).union(*replies.values()),
            "duplicate or unrelated opening rows")
    for root, ids in replies.items():
        members = {root, *ids}
        require({root, *ids[-2:]} <= received and
                [mid for mid in wire if mid in members] == [root] + [mid for mid in ids if mid in received],
                "missing or unordered opening preview")


def accepted(reads, topic):
    scoped = [r for r in reads if r.get("topic") == topic]
    combined = [r for r in scoped if r["view"] == "topic_opening"]
    require(len(combined) == 1 and not any(r["view"] in ("topic", "topic_dossiers") for r in scoped),
            "missing combined opening or standalone fallback")
    opening = combined[0]
    require(opening["status"] == 200 and not opening.get("error") and opening["bytes"] > 0
            and len(opening["ids"]) <= 32 and len(opening["page"]) == 8, "combined opening refused or oversized")
    return opening


def fill_peak(reads):
    """Hold a slot through decode. Equal wall times must retain JS event order."""
    events = []
    for read in reads:
        begin, end = read["dispatch_seq"], read["decode_seq"]
        require(read.get("read_class") == "background" and type(begin) is type(end) is int
                and 0 < begin < end, "missing background class or malformed fill interval")
        events.extend(((begin, read["at"], 1), (end, read["end"], -1)))
    active = peak = last = prior = 0
    for order, at, delta in sorted(events):
        require(order > prior and valid(at) and at >= last, "incomplete or reordered fill events")
        active += delta
        peak = max(peak, active)
        prior, last = order, at
    require(active == 0 and peak <= 3, "more than three concurrent fills")
    return peak


def read_mix(reads, before):
    # Only an explicit background header allows a dispatch to straddle a
    # milestone between runs. fill_stats independently checks every fill.
    actual = {k: sorted(r["view"] for r in group) for k, group in before.items()}
    foreground = {k: sorted(r["view"] for r in group if r.get("read_class") != "background")
                  for k, group in before.items()}
    background = sorted(r["view"] for r in reads if r.get("read_class") == "background"
                        and (r["view"] != "topic_messages" or "root" not in r))
    return dict(actual_fetches=actual, foreground_fetches=foreground, background_reads=background)


def star_batches(reads, start, record):
    # Keep every batch, including repeats. A partial page's cursor is the
    # last returned topic. A complete page has an explicit null cursor.
    result = []
    for read in reads:
        if read["view"] != "outline_star_pages":
            continue
        batch = {k: read[k] for k in ("topic_ids", "ids", "next_cursor", "status", "bytes",
                                      "error", "dispatch_seq", "read_class") if k in read}
        batch["from_ready_ms"] = read["at"] - start - record["ready_ms"]
        batch["from_card_ms"] = read["at"] - start - record["first_card_ms"]
        result.append(batch)
    return result


def milestones(row, origin, paired):
    record = row["record"]
    events = [(r["dispatch_seq"], r["at"]) for r in row["reads"]]
    events += [(r["decode_seq"], r["end"]) for r in row["reads"] if r["view"] == "topic_messages"]
    events += [(e["seq"], e["at"]) for e in row["marks"] + row["queued"]]
    if "resume" in row:
        events.append((row["resume"]["seq"], row["resume"]["at"]))
    last = 0
    for i, (order, at) in enumerate(sorted(events), 1):
        require(type(order) is int and order == i and valid(at) and at >= last, "missing or out-of-order event")
        last = at
    require(len(events) == row["serial"], "incomplete event trace")
    if not paired:
        require(not row["queued"], "unexpected queue in control")
        start = 0 if record["opening"] == "cold" else record["started_ms"] - origin
        # Pre-Chat builds have no observer. Include uncertain starts in the read budget.
        before = {key: [r for r in row["reads"] if r["at"] <= start + record[key] + 0.5] for key in ENDPOINTS}
        return start, read_mix(row["reads"], before)
    marks = row["marks"]
    require(sorted(m["name"] for m in marks) == ["first_card", "ready"], "missing or duplicate milestone")
    start = marks[0]["start"]
    require(valid(start) and abs(start + origin - record["started_ms"]) <= 0.5
            and (record["opening"] != "cold" or start == 0), "wrong opening clock")
    fetches = {}
    for m in marks:
        key = m["name"] + "_ms"
        require(m["topic"] == record["topic_id"] and m["start"] == start and m["at"] - start == record[key]
                and all(m["seq"] < q["seq"] for q in row["queued"]), "early queue or wrong milestone")
        fetches[key] = [r for r in row["reads"] if r["dispatch_seq"] < m["seq"]]
    return start, read_mix(row["reads"], fetches)


def fill_stats(row, topic, start, opening, replies, counts, *, typing_root=None):
    cursors = {d["root"]: d["cursor"] for d in opening["page"]}
    expected = {root: ids[-counts[root]:-2] for root, ids in replies.items() if counts[root] > 2}
    queue = row["queued"]
    messages = [r for r in row["reads"] if r["view"] == "topic_messages"]
    reads = [r for r in messages if "root" in r]
    lookups = [r for r in messages if "root" not in r]
    require(Counter(q["root"] for q in queue) == Counter(expected.keys()) == Counter(r["root"] for r in reads),
            "early, missing, duplicate or stale fill")
    # The typing exercise can refresh the selected root after the common
    # paint. The probe records returned IDs, not the request's message_ids.
    # Paint has no event sequence number, so a tied timestamp is ambiguous.
    # Keep the entire observation, including bytes, in the measured record.
    if lookups:
        require(len(lookups) == 1 and typing_root in expected and row.get("typing") is True,
                "unexpected topic_messages read without a dossier")
        lookup = lookups[0]
        require(lookup.get("topic") == topic and lookup.get("ids") == [typing_root]
                and not {"limit", "cursor", "layout", "error"}.intersection(lookup)
                and lookup.get("read_class") == "background" and lookup.get("status") == 200
                and type(lookup.get("bytes")) is int and lookup["bytes"] > 0 and lookup.get("held") == 0
                and max(r["decode_seq"] for r in reads) < lookup["dispatch_seq"] < lookup["decode_seq"]
                and row["painted"] < lookup["at"] <= lookup["end"],
                "wrong or premature typing lookup")
    peak = fill_peak(reads)
    order = {entry["root"]: entry for entry in queue}
    samples = []
    for r in reads:
        root = r["root"]
        q, want = order[root], expected[root]
        require(q["topic"] == r["topic"] == topic and q["seq"] < r["dispatch_seq"]
                and all(q["at"] >= m["at"] and q["seq"] > m["seq"] for m in row["marks"])
                and q["at"] <= r["at"] <= r["end"] <= row["filled"][root]["at"],
                "early fill, stale destination or premature paint")
        require(r["status"] == 200 and not r.get("error") and r["layout"] is True and r["bytes"] > 0
                and cursors[root] is not None and r["cursor"] == cursors[root] and r["limit"] == len(want)
                and r["ids"] == want, "wrong fill cursor, quantity, order or reply identities")
        samples.append(dict(root=root, queued_ms=q["at"]-start, started_ms=r["at"]-start,
                            read_class=r["read_class"], dispatch_seq=r["dispatch_seq"], decode_seq=r["decode_seq"],
                            queue_ms=r["at"]-q["at"], end_ms=r["end"]-start, cursor=r["cursor"],
                            rows=len(r["ids"]), bytes=r["bytes"]))
    return samples, peak, lookups


def anchor_stats(row, replies, exercise):
    if exercise in ("middle", "typing"):
        held = row["resume"]
        require(min(q["seq"] for q in row["queued"]) < held["seq"] < min(
            r["decode_seq"] for r in row["reads"] if r["view"] == "topic_messages"),
            "interaction outside pending fill")
        root = list(replies)[5]
        if exercise == "middle":
            require(row["scrolled"] > 1 and len(replies[root]) == 60 and
                    held["before"]["id"] == replies[root][29], "never scrolled to reply 30")
        else:
            require(row["typing"] is True, "lost writing, focus or selection")
    else:
        require("resume" not in row, "unplanned change to reading position")
    results = {}
    for q in row["queued"]:
        require(all(q.get(k) for k in ("before", "after", "last")), "incomplete reading anchor trace")
        queued = q["before"]
        resumed = "resume" in row and q["seq"] < row["resume"]["seq"]
        require(("resumed" in q) == resumed and (not resumed or q["resumed"] == row["resume"]["before"]),
                "missing or unexplained anchor reset")
        before, after, last = q.get("resumed", queued), q["after"], q["last"]
        require(all(p and p["id"] in replies[p["root"]] and 0 <= p["header"] <= p["top"] < p["bottom"] <= 950
                    and 0 <= p["left"] < p["right"] <= row["width"]
                    for p in (queued, before, after, last)), "missing fully visible reading anchor")
        require(not q.get("lost") and all(p["root"] == before["root"] and p["id"] == before["id"]
                    and abs(p["top"] - before["top"]) <= q["peak"] for p in (after, last))
                and row["filled"][q["root"]]["at"] <= after["at"] <= row["painted"]
                and valid(q["peak"]) and q["peak"] <= 1, "lost reading anchor or shift over 1 CSS px")
        results[q["root"]] = dict(queued=queued, before=before, after=after, last=last, peak_px=q["peak"])
    return results


def common_frames(row, replies, views, counts, paired):
    first = row["candidate"]
    require(set(first["drawn"]) == set(replies) and first["drawn"] == row["common"] == row["final"]
            and first["at"] <= row["painted"] and not row.get("wrongView"),
            "missing simultaneous fill or changed frame")
    for root, ids in replies.items():
        common = row["common"][root]
        require(row["filled"][root]["at"] <= first["at"] and
                (not paired or common["view"] == views[root] and
                 common.get("rendered") == [views[root]] * len(common["ids"])),
                "wrong common mode, reply surface or premature paint")
        newest(common["ids"], ids, counts[root])


def measure(row, board, route, engine, origin, mode, limit, paired, delay, seen, exercise=None, width=1280):
    topic = TOPICS[ROUTES.index(route)]
    fixture = board["boards"][topic]
    replies = fixture["replies"]
    read = accepted(row["reads"], topic)
    record = row["record"]
    topic_open_timing.validate(record)
    require(row["valid"] and row["topic"] == record["topic_id"] == topic and row["clicks"] == int(route == "switch")
            and record["opening"] == route and record["build"] == board["build"] and record["browser"] == engine
            and record["device"] == "desktop" and record["messages"] == fixture["messages"]
            and record["dropped_reads"] == record["busy_fallbacks"] == 0 and record["id"] not in seen
            and "outcome" not in record, "missing, interrupted, busy, duplicate or wrong opening")
    seen.add(record["id"])
    marked = [r for r in record["reads"] if r["view"] == "topic_opening"]
    first, ready = (record[k] for k in ENDPOINTS)
    require(len(marked) == 1 and valid(first) and valid(ready) and valid(record["burst_ms"])
            and marked[0]["start_ms"] <= marked[0]["end_ms"] <= record["burst_ms"] <= min(first, ready)
            and record["elapsed_ms"] == max(first, ready), "bad read or milestone order")
    require(valid(read["held"]) and (read["held"] >= delay - 1 if delay else not read["held"]),
            "missing delay or contaminated control")
    roots = fixture["roots"]
    require(tuple(map(len, replies.values())) == SHAPE and list(replies) == roots[-8:]
            and read["open"] == len(roots) and {d["root"] for d in read["page"]} == set(replies)
            and set(row["first"]) == set(row["filled"]) == set(row["final"]) == set(replies),
            "seeded, opened and painted targets differ")
    opening_order(read["ids"], replies)
    views = dict.fromkeys(replies, mode)
    if exercise == "boundary":
        views[roots[-8]] = "cards"
    require(row["width"] == width and fixture["defaults"]["views"] == views, "wrong viewport or fixture defaults")
    if paired:
        require(read["defaults"] == {"revision": fixture["defaults"]["changes"] + 1, "count": limit,
                                     "views": views, "default_view": mode, "rawHistory": False}, "real preference adapter absent or ignored")
    start, fetches = milestones(row, origin, paired)
    counts = {root: limit if view == "chat" else 2 for root, view in views.items()}
    typing_root = roots[-3] if paired and exercise == "typing" and mode == "chat" else None
    fills, peak, lookups = fill_stats(row, topic, start, read, replies, counts, typing_root=typing_root)
    common_frames(row, replies, views, counts, paired)
    anchors = anchor_stats(row, replies, exercise)
    targets = {}
    for root, ids in replies.items():
        count = counts[root]
        before, filled, final = (row[name][root] for name in ("first", "filled", "final"))
        require(not paired or before["view"] == filled["view"] == final["view"] == views[root], "wrong initial or final mode")
        preview_extras = newest(before["ids"], ids, 2)
        if exercise == "middle" and root == roots[-3]:
            require(ids[29] in preview_extras and ids[29] in final["ids"], "lost marked reply 30")
        require(before["at"] <= filled["at"] <= row["painted"] and set(before["ids"]) <= set(read["ids"])
                and set(preview_extras).isdisjoint(ids[-count:-2]),
                "wrong first preview or fill timestamp")
        extra = newest(filled["ids"], ids, count)
        require(newest(final["ids"], ids, count) == extra and set(extra) <= set(read["ids"]),
                "unexplained extras or unstable reply set")
        targets[root] = dict(replies=len(ids), first_preview_ms=before["at"]-start, filled_ms=filled["at"]-start,
                             newest=ids[-count:], preview_extras=preview_extras, extras=extra)
    working = row["working"]
    loaded = set(working["loaded"]) & set(roots)
    require(set(replies) <= loaded and working["pressure"] is None, "lost opening roots or working-set pressure")
    card, writing = topic_open_timing.opening_times(record)
    return dict(first_card_ms=first, ready_ms=ready, filled_ms=row["painted"]-start,
                card_after_reads_ms=card, ready_after_card_ms=writing, targets=targets,
                seeded=len(roots), loaded=len(loaded), painted=len(row["final"]), gaps=working["gaps"],
                width=width, anchors=anchors, opening_bytes=read["bytes"], **fetches,
                opening_rows=len(read["ids"]), reads=len(row["reads"]), fill_reads=len(fills), fills=fills,
                peak_fills=peak, typing_lookups=lookups, star_batches=star_batches(row["reads"], start, record),
                first_queue_ms=min((f["queued_ms"] for f in fills), default=None),
                pre_ready_reads=sorted(r["view"] for r in record["reads"]),
                views=dict(Counter(r["view"] for r in row["reads"])))


def check_reads(a, b, controls=None):
    for field in ("pre_ready_reads", "foreground_fetches", "background_reads"):
        require(a[field] == b[field], f"opening read mix changed in {field}")
    if controls is None:
        return

    # Both arms must fit ONE pre-Chat run, including all background
    # dispatches at each milestone. Never pool per-view or per-mark maxima.
    def fits(sample):
        return (all(not (Counter(a[field]) - Counter(sample[field]))
                    for field in ("pre_ready_reads", "background_reads"))
                and all(not (Counter(arm[field][key]) - Counter(sample[field][key]))
                        for arm in (a, b) for field in ("actual_fetches", "foreground_fetches") for key in ENDPOINTS))

    require(len(controls) >= 5 and any(fits(pair[side]) for pair in controls for side in ("a", "b")),
            "extra opening fetch relative to pre-Chat controls")


def spread(rounds):
    require(len(rounds) >= 5, "need at least five paired rounds")
    def width(key):
        values = [r[side][key] for r in rounds for side in ("a", "b")]
        require(all(map(valid, values)), "non-finite control")
        return max(values) - min(values)
    return {key: width(key) for key in ENDPOINTS}


def assess(noise, plants, comparison=None):
    require(len(plants) >= 5 and (comparison is None or len(comparison) >= 5), "too few rounds")
    results = {}
    for key in ENDPOINTS:
        floor = noise[key]
        planted = [r["b"][key] - r["a"][key] for r in plants]
        changes = [] if comparison is None else [r["b"][key] - r["a"][key] for r in comparison]
        delta = median(changes) if changes else None
        results[key] = dict(spread_ms=floor, plant_ms=planted, delta_ms=changes, median_ms=delta,
                            resolved=0 < floor <= 10 and min(planted) > floor and
                            (delta is None or delta <= floor and delta < 10))
    return results
