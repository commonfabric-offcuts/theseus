from __future__ import annotations

"""Completion attestation shared by the release and CI Compose readers."""

ENGINES = ("chromium", "webkit")
LEGACY_PHASES = [f"{phase}:{engine}" for phase in ("run", "runAnswering", "runSending") for engine in ENGINES]
PHASES = [f"{phase}:{engine}" for phase in ("run", "runAnswering", "runPencil", "runPencilMutants", "runSending")
          for engine in ENGINES]
CURRENT_FIELDS = {"phaseCleanupEvidence", "pencilInputHashes"}
MISSING = "none recorded"
PART_PLAN_REFERENCE = b"new URL('../tools/compose-parts.json', import.meta.url)"


def bounded_at(source):
    """Recognize a checked harness that runs assignments from the reviewed plan."""
    return PART_PLAN_REFERENCE in source



def phases_at(source):
    """Select the whole-mode plan declared by the checked harness source."""
    declaration = next((line for line in source.splitlines() if line.startswith(b"const PHASES = ")), b"")
    has_pencil = (b"[runPencil]" in declaration, b"[runPencilMutants]" in declaration)
    if has_pencil == (True, True):
        return PHASES
    if has_pencil == (False, False):
        return LEGACY_PHASES
    raise ValueError("the Compose source declares an incomplete Pencil phase plan")


def cleanup_problem(record, phases):
    """Check each phase's ordered browser closure and both fixture exits."""
    phase_receipts = record.get("phaseCleanupEvidence")
    expected = [
        {"phase": phase, "engine": engine, "browserClosed": True, "primary": None, "browserCloseError": None}
        for phase, engine in (label.split(":") for label in phases)
    ]
    if not isinstance(phase_receipts, list) or len(phase_receipts) != len(expected):
        return "the ordered Compose phase cleanup receipts are missing or incomplete"
    for receipt, wanted in zip(phase_receipts, expected):
        if (not isinstance(receipt, dict) or receipt.get("browserClosed") is not True
                or any(key not in receipt or receipt[key] != value for key, value in wanted.items())):
            return "the ordered Compose phase cleanup receipts disagree with the plan"
    short = record.get("shortFixture")
    if (not isinstance(short, dict) or type(short.get("exitCode")) is not int or short["exitCode"] != 0
            or short.get("exitSignal", MISSING) is not None or short.get("errors") != ""):
        return "the short Compose fixture did not exit cleanly"
    if record.get("fixtureErrors") != "" or record.get("harnessError", MISSING) is not None:
        return "the Compose fixture or harness reported an error"
    return None


def completion_problem(report, phases=None):
    """Return why a whole receipt fails, or None when completion is attested."""
    if not isinstance(report, dict):
        return "the Compose report is not a record"
    if phases is None:
        # Older local summaries may predate source-linked receipt fields.
        phases = PHASES if CURRENT_FIELDS.intersection(report) else LEGACY_PHASES
    code, signal = report.get("fixtureExitCode"), report.get("fixtureExitSignal", MISSING)
    if type(code) is not int or code != 0 or signal is not None:
        return "its fixture exited %r (signal %r), not 0 with no signal" % (code, signal)
    for field in ("plannedPhases", "completedPhases"):
        if report.get(field) != phases:
            return "its %s are %r, not %s" % (field, report.get(field), ", ".join(phases))
    if report.get("harnessCompleted") is not True:
        return "the harness did not complete (harnessCompleted %r)" % report.get("harnessCompleted")
    if report.get("browserClosed") is not True:
        return "the browser did not close"
    if phases == PHASES:
        if report.get("filter", MISSING) != "" or report.get("partition", MISSING) is not None:
            return "the Compose receipt used a partial execution selector"
        return cleanup_problem(report, phases)
    return None
