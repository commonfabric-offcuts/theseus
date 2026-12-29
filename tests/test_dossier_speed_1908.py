"""Small negative controls for the separate, opt-in dossier experiment."""

from __future__ import annotations

from copy import deepcopy
import json
import unittest
from unittest.mock import Mock

from dossier_speed_1908.run import arguments, check_toggles, record_pair
from dossier_speed_1908.fixture import HISTORY, SHAPE, TOPICS, build_seed, preferences, resolve, toggle_board
from dossier_speed_1908.stats import (
    ENDPOINTS, accepted, anchor_stats, assess, check_reads, common_frames, fill_peak, fill_stats, milestones, newest,
    opening_order, read_mix, spread, star_batches,
)


def timed(a, b):
    return dict(a=dict.fromkeys(ENDPOINTS, a), b=dict.fromkeys(ENDPOINTS, b))


class DossierTiming(unittest.TestCase):
    def test_opening_scale_does_not_resize_the_mounted_trial(self):
        class Ledger:
            def __init__(self, seed):
                self.ledger, self.opened = [], []
                self.populate()

            def command(self, kind, args, target=None, *rest, **kwargs):
                if kind == "stack.level" and args["level"] == "open":
                    self.opened.append(target["message_id"])

            def post(self, topic, body="", parent=None, **kwargs):
                seq = len(self.ledger) + 1
                self.ledger.append(dict(topic_id=topic, id=seq, seq=seq, reply_to=parent))
                return seq

            topic = post

        for count, exercise in ((723, "timed"), (723, "boundary"), (723, "middle"), (9, "timed")):
            board = build_seed(Ledger, None, count, exercise)
            self.assertEqual(board.dossiers, 2 * count + 50)
            targets = []
            for topic in TOPICS:
                posts = [p for p in board.ledger if p["topic_id"] == topic]
                roots = [p["id"] for p in posts if not p["reply_to"]]
                self.assertEqual(len(roots), count)
                self.assertEqual(tuple(sum(p["reply_to"] == r for p in posts) for r in roots[-8:]), SHAPE)
                targets.extend(roots[-8:])
            short = toggle_board(board.ledger)
            self.assertEqual(len(short["roots"]), 50)
            self.assertEqual(board.opened, targets + short["roots"])
            self.assertEqual(short["replies"], {root: root + 1 for root in short["roots"]})
            with self.assertRaises(ValueError):
                toggle_board(board.ledger[:-1])
            board.ledger[-1]["id"] = board.ledger[-3]["id"]
            with self.assertRaises(ValueError):
                toggle_board(board.ledger)

    def test_sample_and_mounted_counts_are_independent(self):
        flags = ["--out", "/unused", "--commit", "a" * 40]
        args = arguments(flags)
        self.assertEqual((args.open_dossiers, args.scale_source, args.sample_time, args.inaccessible),
                         (723, "proxy", "2026-12-27T20:01-08:00", 0))
        custom = arguments(flags + ["--open-dossiers", "50"])
        self.assertEqual((custom.scale_source, custom.sample_time, custom.inaccessible), ("provisional", None, None))

    def test_switches_verify_every_loaded_and_mounted_pair_even_across_pages(self):
        roots = [f"root-{i}" for i in range(50)]
        replies = {root: f"reply-{i}" for i, root in enumerate(roots)}
        seed = dict(roots=roots, replies=replies)
        ids = roots + list(replies.values())
        drawn = [dict(root=root, heads=[root], replies=[replies[root]]) for root in reversed(roots)]
        state = dict(seeded=50, loaded=50, painted=50, loaded_ids=ids, drawn=drawn, runs=7, gaps=6, pressure=None)
        check_toggles([state], False, seed)
        check_toggles([dict(state, runs=1, gaps=0)], False, seed)
        switches = [state] + [dict(state, view=view, rendered=view, drift_px=1) for view in ("chat", "cards")]
        check_toggles(switches, True, seed)
        for index, wrong in ((1, "cards"), (2, "chat")):
            for patch in (dict(rendered=wrong), dict(drift_px=1.01)):
                stale = deepcopy(switches)
                stale[index].update(patch)
                with self.assertRaises(ValueError):
                    check_toggles(stale, True, seed)
        for patch in (dict(seeded=723, loaded=723, painted=723), dict(loaded=49), dict(painted=49),
                      dict(gaps=0), dict(pressure=[]), dict(loaded_ids=ids[:-1]),
                      dict(loaded_ids=ids[:-1] + [ids[0]]), dict(loaded_ids=["other"] + ids[1:]),
                      dict(drawn=drawn[1:] + [drawn[-1]]), dict(drawn=drawn + [drawn[0]]),
                      dict(drawn=drawn[1:] + [dict(drawn[0], heads=[])]),
                      dict(drawn=drawn[1:] + [dict(drawn[0], replies=[])]),
                      dict(drawn=drawn[1:] + [dict(drawn[0], replies=drawn[0]["replies"] * 2)]),
                      dict(drawn=[dict(drawn[0], replies=drawn[1]["replies"]),
                                  dict(drawn[1], replies=drawn[0]["replies"])] + drawn[2:])):
            for index in range(3):
                invalid = switches.copy()
                invalid[index] = dict(switches[index], **patch)
                with self.assertRaises(ValueError):
                    check_toggles(invalid, True, seed)

    def test_history_uses_distinct_post_boundaries(self):
        posts = [{"seq": i * 3 + 1} for i in range(HISTORY)]
        self.assertEqual(preferences(posts, 0, "cards", 7)["history"], [])
        for mode in ("cards", "chat"):
            long = preferences(posts, HISTORY, mode, 7)
            self.assertEqual(long["initial"], mode)
            history = long["history"]
            self.assertEqual([p["seq"] for p in posts], [entry["after_seq"] for entry in history])
            self.assertTrue(all(a["view"] != b["view"] for a, b in zip(history, history[1:])))
            self.assertEqual(history[-1]["view"], mode)
        with self.assertRaises(ValueError):
            preferences(posts[:1] * HISTORY, HISTORY, "chat", 15)

    def test_default_changes_apply_only_to_new_dossiers(self):
        prefs = preferences([], 0, "cards", 7)
        db = Mock()
        root_seqs = {"first": 10, "second": 11, "third": 13}

        def views(*roots):
            db.execute.return_value.fetchone.return_value = (json.dumps(prefs),)
            return resolve(db, "defaults", [root_seqs[root] for root in roots])[1]

        prefs.update(revision=2, view="chat")
        prefs["history"].append({"after_seq": 10, "view": "chat"})
        self.assertEqual(views("first", "second"), ["cards", "chat"])

        reply = {"seq": 12, "reply_to": "first"}
        self.assertEqual(views(reply["reply_to"]), ["cards"])

        prefs.update(revision=3, view="cards")
        prefs["history"].append({"after_seq": reply["seq"], "view": "cards"})
        self.assertEqual(views("first", "second", "third"), ["cards", "chat", "cards"])

    def test_attention_rows_cannot_satisfy_newest(self):
        ids = list(range(1, 61))
        self.assertEqual(newest([1, 3, *range(54, 61)], ids, 7), [1, 3])
        for wrong in ([1, 2, 3, 4, 5, 59, 60], [54, 55, 56, 57, 58, 60, 59],
                      [54, 55, 56, 57, 58, 59, 59, 60], [0, *range(54, 61)]):
            with self.assertRaises(ValueError):
                newest(wrong, ids, 7)
        self.assertEqual(len(SHAPE), 8)
        self.assertEqual(set(SHAPE), {7, 15, 60})
        for depth in SHAPE:
            for n in (5, 7, 15, 30):
                self.assertEqual(newest(ids[:depth][-n:], ids[:depth], n), [])

    def test_opening_order_is_checked_before_rendering(self):
        replies = {"a": [1, 2, 3, 4], "b": [5, 6, 7]}
        opening_order(["a", 1, 3, "b", 6, 7, 4], replies)
        for invalid in (["a", 1, 4, "b", 6, 7, 3], ["a", 1, 3, 4, "b", 7, 6],
                        ["a", 1, 3, 4, "b", 5, 7], ["a", 3, 4, "b", 6, 6, 7]):
            with self.assertRaises(ValueError):
                opening_order(invalid, replies)

    def test_rejected_combined_opening_cannot_pass_via_fallback(self):
        read = dict(topic="t", view="topic_opening", status=200, bytes=123, ids=list(range(24)), page=[{}] * 8)
        fill = dict(topic="t", view="topic_messages", root="r")
        self.assertIs(accepted([read, fill], "t"), read)
        for wrong in ([read, read], [read, dict(fill, view="topic")], [read, dict(fill, view="topic_dossiers")],
                      [dict(read, ids=list(range(33)))], [dict(read, error="DATABASE_BUSY")], [fill]):
            with self.assertRaises(ValueError):
                accepted(wrong, "t")

    def test_queue_must_follow_both_milestones_on_current_topic(self):
        replies = {"r": list(range(1, 61))}
        opening = {"page": [dict(root="r", cursor=205)]}
        row = dict(queued=[dict(topic="t", root="r", at=129, seq=3)],
                   reads=[dict(view="topic_messages", topic="t", root="r", cursor=205, layout=True,
                               dispatch_seq=4, decode_seq=5, read_class="background",
                               at=140, end=175, status=200, bytes=360, limit=5, ids=list(range(54, 59)))],
                   filled={"r": dict(at=180)}, serial=5)
        for first, ready in ((110, 120), (120, 110)):
            row["record"] = dict(first_card_ms=first, ready_ms=ready, topic_id="t", opening="cold", started_ms=500)
            row["marks"] = [dict(topic="t", name=k, start=0, at=v, seq=1 if v == 110 else 2)
                            for k, v in (("first_card", first), ("ready", ready))]

            def check(trace, count=7):
                start, fetches = milestones(trace, 500, True)
                self.assertEqual(fetches["actual_fetches"], dict.fromkeys(ENDPOINTS, []))
                self.assertEqual(fetches["foreground_fetches"], fetches["actual_fetches"])
                self.assertEqual(fetches["background_reads"], [])
                return fill_stats(trace, "t", start, opening, replies, {"r": count})[0]

            self.assertEqual(check(row)[0]["queue_ms"], 11)
            thirty = deepcopy(row)
            thirty["reads"][0].update(limit=28, ids=list(range(31, 59)))
            self.assertEqual(check(thirty, 30)[0]["rows"], 28)
            for key, patch in (("queued", dict(at=119)), ("queued", dict(topic="departed")),
                               ("reads", dict(cursor=None)), ("reads", dict(limit=30)),
                               ("reads", dict(ids=list(range(58, 53, -1)))),
                               ("reads", dict(ids=[1, 2, 3, 4, 5])), ("reads", dict(bytes=0)),
                               ("reads", dict(end=181))):
                trace = deepcopy(row)
                trace[key][0].update(patch)
                with self.assertRaises(ValueError):
                    check(trace)
            with self.assertRaises(ValueError):
                check(dict(row, reads=row["reads"] * 2))
            with self.assertRaises(ValueError):
                check(dict(row, queued=[]))
            with self.assertRaises(ValueError):
                check(row, 2)

    def test_typing_lookup_after_paint_is_counted_separately_from_all_eight_fills(self):
        roots = list("abcdefgh")
        replies = {root: list(range(1, 61)) for root in roots}
        opening = {"page": [dict(root=root, cursor=i) for i, root in enumerate(roots)]}
        row = dict(typing=True, painted=90, marks=[dict(seq=1, at=1), dict(seq=2, at=2)],
                   queued=[], reads=[], filled={})
        for i, root in enumerate(roots):
            at, seq = 10 * (i + 1), 3 * (i + 1)
            row["queued"].append(dict(topic="t", root=root, at=at, seq=seq))
            row["reads"].append(dict(view="topic_messages", topic="t", root=root, cursor=i, layout=True,
                                     dispatch_seq=seq + 1, decode_seq=seq + 2, read_class="background",
                                     at=at + 1, end=at + 2, status=200, bytes=360, limit=5, ids=list(range(54, 59))))
            row["filled"][root] = dict(at=at + 3)

        def check(trace, target=roots[-3]):
            return fill_stats(trace, "t", 0, opening, replies, dict.fromkeys(roots, 7), typing_root=target)

        fills, peak, lookups = check(row)
        self.assertEqual((len(fills), peak, lookups), (8, 1, []))
        lookup = dict(view="topic_messages", topic="t", held=0, read_class="background",
                      at=100, end=101, dispatch_seq=27, decode_seq=28, status=200, bytes=732, ids=["f"])
        row["reads"].append(lookup)
        self.assertEqual(check(row), (fills, peak, [lookup]))
        self.assertEqual(read_mix(row["reads"], {})["background_reads"], ["topic_messages"])
        for target in (None, "e"):
            with self.assertRaises(ValueError):
                check(row, target)
        for trace in (dict(row, typing=False), dict(row, queued=row["queued"][1:]),
                      dict(row, reads=row["reads"][1:]), dict(row, reads=row["reads"] + [lookup]),
                      dict(row, reads=row["reads"] + [row["reads"][0]])):
            with self.assertRaises(ValueError):
                check(trace)
        for patch in (dict(topic="departed"), dict(ids=[]), dict(ids=["f", "g"]), dict(ids=["e"]),
                      dict(cursor=None), dict(limit=1), dict(layout=True), dict(root=None), dict(error="busy"),
                      dict(status=500), dict(bytes=0), dict(read_class="foreground"), dict(held=3),
                      dict(at=89), dict(at=90), dict(end=99), dict(dispatch_seq=26), dict(decode_seq=27)):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                check(dict(row, reads=row["reads"][:-1] + [dict(lookup, **patch)]))

    def test_clock_tie_needs_inline_marks_and_actual_fetch_order(self):
        row = dict(record=dict(topic_id="t", opening="switch", started_ms=510, first_card_ms=20, ready_ms=20),
                   marks=[dict(topic="t", name=name, at=30.25, start=10.25, seq=i)
                          for name, i in (("ready", 1), ("first_card", 3))],
                   reads=[dict(view="preference", dispatch_seq=2, at=30.25)],
                   queued=[dict(seq=4, topic="t", at=30.25)], serial=4)
        expected = {"ready_ms": [], "first_card_ms": ["preference"]}
        self.assertEqual(milestones(row, 500, True), (10.25, dict(actual_fetches=expected,
                                                                  foreground_fetches=expected, background_reads=[])))
        early = deepcopy(row)
        early["marks"][1]["seq"], early["queued"][0]["seq"] = 4, 3
        with self.assertRaises(ValueError):
            milestones(early, 500, True)
        stale = deepcopy(row)
        stale["marks"][0]["topic"] = "departed"
        with self.assertRaises(ValueError):
            milestones(stale, 500, True)
        departed = deepcopy(row)
        departed["marks"].pop()
        departed["queued"][0]["seq"] = departed["serial"] = 3
        with self.assertRaises(ValueError):
            milestones(departed, 500, True)

    def test_three_slots_include_decode_and_require_background(self):
        def reads(*pairs):
            return [dict(at=100, end=100, read_class="background", dispatch_seq=a, decode_seq=b)
                    for a, b in pairs]
        self.assertEqual(fill_peak(reads((1, 4), (2, 6), (3, 7), (5, 8))), 3)
        with self.assertRaises(ValueError):
            fill_peak(reads((1, 5), (2, 6), (3, 7), (4, 8)))
        serial = reads((1, 2), (3, 4), (5, 6), (7, 8))
        self.assertEqual(fill_peak(serial), 1)
        del serial[2]["read_class"]
        with self.assertRaises(ValueError):
            fill_peak(serial)
        serial[2]["read_class"] = "foreground"
        with self.assertRaises(ValueError):
            fill_peak(serial)

    def test_two_common_frames_and_historical_mode(self):
        replies = {i: list(range(depth)) for i, depth in enumerate(SHAPE)}
        counts = {0: 2, **dict.fromkeys(range(1, 8), 7)}
        views = {0: "cards", **dict.fromkeys(range(1, 8), "chat")}
        drawn = {i: dict(ids=ids[-counts[i]:], view=views[i], rendered=[views[i]] * counts[i])
                 for i, ids in replies.items()}
        row = dict(candidate=dict(at=110, drawn=deepcopy(drawn)), common=deepcopy(drawn), final=drawn,
                   filled={i: dict(at=105) for i in replies}, painted=120)
        common_frames(row, replies, views, counts, True)
        for root in (0, 1):
            wrong = deepcopy(row)
            for sample in (wrong["candidate"]["drawn"], wrong["common"], wrong["final"]):
                sample[root]["rendered"][0] = "cards" if root else "chat"
            with self.assertRaises(ValueError):
                common_frames(wrong, replies, views, counts, True)
        for point in ("candidate", "common", "final"):
            trace = deepcopy(row)
            stage = trace[point]["drawn"] if point == "candidate" else trace[point]
            del stage[7 if point == "candidate" else 0]
            with self.assertRaises(ValueError):
                common_frames(trace, replies, views, counts, True)
        for stage in (row["candidate"]["drawn"], row["common"], row["final"]):
            stage[0]["view"] = "chat"  # Using the new preference for the older root.
        with self.assertRaises(ValueError):
            common_frames(row, replies, views, counts, True)

    def test_visible_anchor_cannot_disappear_or_be_replaced(self):
        replies = {i: list(range(1, n + 1)) for i, n in enumerate(SHAPE)}
        before = dict(root=5, id=30, top=80, bottom=116, header=76, left=4, right=388)
        q = dict(root=1, seq=4, before=dict(before, id=59), resumed=before, peak=1,
                 after=dict(before, at=10, top=81), last=before)
        row = dict(queued=[q], resume=dict(seq=6, before=before), filled={1: dict(at=9)}, painted=12, width=390,
                   scrolled=250, reads=[dict(view="topic_messages", decode_seq=7)], typing=True)
        for case in ("middle", "typing"):
            self.assertEqual(anchor_stats(row, replies, case)[1]["peak_px"], 1)
            for patch in (dict(peak=1.01), dict(lost=True), dict(after=None), dict(after=dict(before, at=10, id=29)),
                          dict(before=dict(before, top=75)), dict(last=dict(before, top=82)),
                          dict(peak=0, after=dict(before, at=10, header=100)),
                          dict(after=dict(before, at=10, right=391)), dict(last=dict(before, left=-1)),
                          dict(last=dict(before, bottom=951)), dict(peak=0, lost=True, after=dict(before, at=10))):
                with self.assertRaises(ValueError):
                    anchor_stats(dict(row, queued=[dict(q, **patch)]), replies, case)
        with self.assertRaises(ValueError):
            anchor_stats(dict(row, typing=False), replies, "typing")
        with self.assertRaises(ValueError):
            anchor_stats(dict(row, scrolled=0), replies, "middle")

    def test_background_skew_still_requires_one_real_budget_for_both_arms(self):
        def sample(health, changes, tagged=True):
            reads = [dict(view="bootstrap", at=1, dispatch_seq=1),
                     dict(view="health_light", at=health, dispatch_seq=2),
                     dict(view="changes", at=changes, dispatch_seq=3)]
            if tagged:
                for read in reads[1:]:
                    read["read_class"] = "background"
            row = dict(record=dict(opening="cold", first_card_ms=20, ready_ms=40),
                       reads=reads, marks=[], queued=[], serial=3)
            return dict(pre_ready_reads=["bootstrap"], **milestones(row, 0, False)[1])

        a, b = sample(20.4, 30), sample(20.8, 40.9)
        self.assertEqual(a["actual_fetches"]["first_card_ms"], ["bootstrap", "health_light"])
        self.assertEqual(b["actual_fetches"]["ready_ms"], ["bootstrap", "health_light"])
        self.assertEqual(b["background_reads"], ["changes", "health_light"])
        check_reads(a, b)
        check_reads(a, b, [dict(a=a, b=b)] * 5)
        with self.assertRaises(ValueError):
            check_reads(sample(20.4, 30, False), sample(20.8, 40.9, False))
        with self.assertRaises(ValueError):
            check_reads(b, a, [dict(a=b, b=b)] * 5)
        # Each arm fits a different observation. Neither covers both.
        x, y = sample(20.4, 40.9), sample(20.8, 30)
        with self.assertRaises(ValueError):
            check_reads(x, y, [dict(a=x, b=y)] * 5)
        extra = deepcopy(b)
        extra["background_reads"].append("changes")
        with self.assertRaises(ValueError):
            check_reads(b, extra)
        with self.assertRaises(ValueError):
            check_reads(extra, extra, [dict(a=a, b=b)] * 5)

    def test_shared_extra_fetch_fails_against_pre_chat(self):
        base = dict(pre_ready_reads=["topic_opening"], actual_fetches={k: ["topic_opening"] for k in ENDPOINTS},
                    foreground_fetches={k: ["topic_opening"] for k in ENDPOINTS}, background_reads=[])
        controls = [dict(a=base, b=base)] * 5
        check_reads(base, base, controls)
        for key in ENDPOINTS:
            for read in ("preference", "topic_opening"):
                arm = deepcopy(base)
                arm["actual_fetches"][key].append(read)
                with self.assertRaises(ValueError):
                    check_reads(arm, arm, controls)

    def test_star_batches_keep_repeats_requested_topics_and_partial_cursors(self):
        page = dict(view="outline_star_pages", topic_ids=["x", "y"], ids=["x", "y"], next_cursor=None,
                    read_class="background", at=40, dispatch_seq=1, status=200, bytes=186)
        partial = dict(page, at=51, dispatch_seq=3, ids=["x"], next_cursor="x")
        reads = [page, dict(view="changes"), partial, dict(page, at=60, dispatch_seq=4)]
        batches = star_batches(reads, 10, dict(ready_ms=30, first_card_ms=25))
        self.assertEqual([r["dispatch_seq"] for r in batches], [1, 3, 4])
        self.assertEqual([r["next_cursor"] for r in batches], [None, "x", None])
        self.assertEqual(batches[1]["topic_ids"], ["x", "y"])
        self.assertEqual(batches[1]["ids"], ["x"])
        self.assertEqual(batches[1]["from_ready_ms"], 11)
        self.assertEqual(batches[1]["from_card_ms"], 16)

    def test_read_mismatch_fails_calibration_without_losing_the_range(self):
        report, data = dict(findings=[]), dict(cold=[])
        a = dict(pre_ready_reads=[], foreground_fetches={}, background_reads=["outline_star_pages"] * 2,
                 first_card_ms=105, ready_ms=140)
        b = dict(a, background_reads=a["background_reads"] + ["outline_star_pages"], ready_ms=177)
        pair = dict(b=dict(cold=b), a=dict(cold=a))
        args = (report, data, "chromium-0", "cards-control", "cold")
        record_pair(*args, pair, None)
        for _ in range(4):
            record_pair(*args, dict(a=pair["a"], b=pair["a"]), None)
        self.assertEqual(len(report["findings"]), 1)
        self.assertEqual(report["findings"][0][:4], ["chromium-0", "cards-control", "cold", 0])
        self.assertIn("background_reads", report["findings"][0][-1])
        self.assertEqual(data["cold"][0]["order"], ["b", "a"])
        self.assertEqual(spread(data["cold"])["ready_ms"], 37)
        with self.assertRaisesRegex(ValueError, "background_reads"):
            record_pair(*args, pair, data["cold"])
        self.assertEqual(len(data["cold"]), 5)

    def test_every_plant_must_clear_unchanged_range(self):
        controls = [timed(101, 102), timed(103, 100), timed(101, 101), timed(102, 100), timed(104, 101)]
        bands = spread(controls)
        self.assertEqual(bands, dict.fromkeys(ENDPOINTS, 4))
        plants = [timed(100, 110)] * 5
        compare = [timed(100, 103)] * 5
        for check in assess(bands, plants, compare).values():
            self.assertTrue(check["resolved"])
        for width, trials, actual in ((4, plants[:4] + [timed(100, 104)], compare),
                                      (4, plants, [timed(100, 105)] * 5),
                                      (0, plants, compare), (11, [timed(100, 128)] * 5, compare),
                                      (10, [timed(100, 125)] * 5, [timed(100, 110)] * 5)):
            checks = assess(dict.fromkeys(ENDPOINTS, width), trials, actual)
            self.assertFalse(any(r["resolved"] for r in checks.values()))
        with self.assertRaises(ValueError):
            spread(controls[:4])
        with self.assertRaises(ValueError):
            assess(bands, plants[:4])
