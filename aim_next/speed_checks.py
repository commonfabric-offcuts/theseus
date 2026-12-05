from __future__ import annotations

"""Release 455 measure definitions shared by the release recorder and deploy gate."""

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
SOURCES = tuple(PREFIX + name for name, _, _, _ in METRICS)


def definitions():
    return [dict(check_id="speed-" + slug, group_name="Release speed", position=index, name=name,
                 kind="measure", source=PREFIX + slug, unit=unit, better="lower", target_value=target,
                 tolerance=0, repeats=REPEATS)
            for index, (slug, name, unit, target) in enumerate(METRICS, 1)]
