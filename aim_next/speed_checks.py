from __future__ import annotations

"""Release 455 measure definitions shared by the release recorder and deploy gate."""

import math
from statistics import median

PREFIX = "release-check:speed-"
STEP = "release-speed"
REPEATS = 3

# The latency ceilings for the link and ordinary Reader use the upper end of
# Triage's #7707 measurements minus the requested improvement. Keep the exact
# medians, delayed Reader difference and the extra link read in the evidence.
METRICS = (
    ("cold-card", "Cold open to first card after reads", "ms", 300),
    ("switch-card", "Topic switch to first card after reads", "ms", 300),
    ("cold-ready", "First card to writing ready", "ms", 1000),
    ("cold-stars", "Star reads on a cold open", "reads", 24),
    ("switch-stars", "Star reads on a topic switch", "reads", 24),
    ("resident-jump", "Resident starred dossier jump", "ms", 30),
    ("resident-reads", "Anchored reads on a resident star jump", "reads", 0),
    ("reader-body", "Reader open to body", "ms", 160),
    ("reader-delay", "Extra Reader body time with an 80 ms editor delay", "ms", 17),
    ("topic-link", "Authored topic link to first card", "ms", 116),
    ("topic-confirmation", "Serial topic confirmations on an authored link", "reads", 0),
)
# Release 702, e393049e, production-scale baseline: 18 Chrome samples across
# three same-code paired runs (r702-cal-1-a369970d, r702-cal-2-7a80f995,
# r702-cal-3-57b6013b), with widest three-sample run-median spread.
# Keep the relative checks above in their existing order.
HARD_METRICS = (
    ("window-card", "First card after reads with three restored pop-out windows", "ms", 195, 43),
    ("window-ready", "Writing ready after reads with three restored pop-out windows", "ms", 195, 43),
    ("outcome-card", "Cold outcome open to first card", "ms", 198.5, 39),
    ("window-commit-reads", "View reads per live commit with three pop-out windows", "reads", 5, 0),
)
# Release 721 warm HTTP calibration, 12 samples per route. Round the largest
# sample plus the usual timing floor up to 5 ms for the outcome targets.
# The release gate compares the paired series for both routes.
TEAM_METRICS = (
    ("team-roster", "Team roster HTTP response", "ms", 145),
    ("team-agent-dossiers", "Team agent dossiers HTTP response", "ms", 35),
)
HARD_SOURCES = frozenset(PREFIX + name for name, _, _, _, _ in HARD_METRICS)
HARD_TIMINGS = frozenset(PREFIX + name for name, _, unit, _, _ in HARD_METRICS if unit == "ms")
SOURCES = tuple(PREFIX + name for name, *_ in METRICS + HARD_METRICS + TEAM_METRICS)
TIMINGS = frozenset(PREFIX + name for name, _, unit, _ in METRICS + TEAM_METRICS if unit == "ms")
WINDOW_COMMIT_READS = PREFIX + "window-commit-reads"
MATCHING_TREES = "matching-trees"
CONFIRM_TIMINGS = "confirm-timings"


def complete_runs(values, repeats):
    return (isinstance(values, list) and len(values) >= repeats
            and all(type(value) in (int, float) and 0 <= value < math.inf for value in values))


def timing_trips(check, live, candidate):
    repeats = check.get("repeats") or 1
    if not complete_runs(live, repeats) or not complete_runs(candidate, repeats):
        return False
    floor = max(5, median(live) * 0.15)
    if check.get("better") == "higher":
        boundary, gap = min(live), min(live) - max(candidate)
    else:
        boundary, gap = max(live), min(candidate) - max(live)
    return gap > max(floor, boundary * (check.get("tolerance") or 0))


def reading_value(source, runs):
    return max(runs) if source == WINDOW_COMMIT_READS else median(runs)


def hard_timing_trips(check, runs):
    target = check.get("target_value")
    return (check["source"] in HARD_TIMINGS and target is not None
            and complete_runs(runs, check.get("repeats") or 1)
            and median(runs) > target)


def confirmed_runs(check, first, replay):
    if hard_timing_trips(check, first) and complete_runs(replay, check.get("repeats") or 1):
        return list(first) + list(replay)
    return first


def hard_limit(baseline, unit, spread=0):
    if unit == "reads":
        return baseline
    return round(baseline + max(5, baseline * 0.15, spread), 4)


def definitions():
    hard = tuple((slug, name, unit, hard_limit(baseline, unit, spread))
                 for slug, name, unit, baseline, spread in HARD_METRICS)
    return [dict(check_id="speed-" + slug, group_name="Release speed", position=index, name=name,
                 kind="measure", source=PREFIX + slug, unit=unit, better="lower", target_value=target,
                 tolerance=0, repeats=REPEATS)
            for index, (slug, name, unit, target) in enumerate(METRICS + hard + TEAM_METRICS, 1)]
