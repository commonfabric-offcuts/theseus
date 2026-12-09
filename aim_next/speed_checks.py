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
ARCHIVE_METRICS = (
    ("archive-write-hold", "Longest write lock hold in the large archive topic", "ms", 99),
    ("archive-open-card", "Large archive open to first card after reads", "ms", 300),
    ("archive-open-ready", "Large archive first card to writing ready", "ms", 1000),
    ("archive-return-scans", "Archive return scans or extra source reads under the write lock", "scans", 0),
)
TOPIC_SOURCES = tuple(PREFIX + name for name, _, _, _ in METRICS)
HARD_LIMITS = {PREFIX + name: limit for name, _, _, limit in ARCHIVE_METRICS}
SOURCES = (*TOPIC_SOURCES, *HARD_LIMITS)
TIMINGS = frozenset(PREFIX + name for name, _, unit, _ in METRICS if unit == "ms")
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


def definitions():
    return [dict(check_id="speed-" + slug, group_name="Release speed", position=index, name=name,
                 kind="measure", source=PREFIX + slug, unit=unit, better="lower", target_value=target,
                 tolerance=0, repeats=REPEATS)
            for index, (slug, name, unit, target) in enumerate((*METRICS, *ARCHIVE_METRICS), 1)]
