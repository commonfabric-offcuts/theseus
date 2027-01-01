"""Mode definitions for tests that replay receipts from earlier Checks plans."""

from __future__ import annotations

from unittest import mock

from tools import known_reds, release_check as check


# The retired part of the Release 1292 plan. Never infer a command from a receipt.
_RETIRED = {
    step.name: step for step in (
        [check.NativeStep(mode, check.PERSISTENCE, ("--" + mode,), "native.json")
         for mode in ("connected", "correction", "cleanup", "images", "freshness", "inline", "navigation",
                      "live", "colors", "asks", "whispers", "work", "light", "list", "notebook", "sources",
                      "wakes", "header", "rail", "conversation", "forms", "pipeline", "targets", "reading")]
        + [check.NativeStep("openings", "tests/reader_openings_native.mjs", (), "native.json"),
           check.NativeStep("reader", check.READER, (), "results.json")]
        + [check.NativeStep("reader-" + mode, check.READER, ("--" + mode,), "results.json")
           for mode in ("mutations", "finished")]
        + [check.NativeStep("webkit-" + mode, check.WEBKIT, ("--" + mode,), "native.json")
           for mode in ("colors", "whispers", "notebook", "rail", "pipeline", "new-line", "reading", "invite", "targets")]
        + [check.NativeStep("compose", check.COMPOSE, (), "native.json"),
           check.NativeStep("fence-copy", check.FENCE_COPY, (), "native.json"),
           check.NativeStep("card-marks", check.CARD_MARKS, (), "native.json")]
    )
}


def prior_browser_steps(test, *names):
    """Add only the fixture's historical modes for the lifetime of one test."""
    historical = {'native-' + name: _RETIRED[name] for name in names}
    extra = {name: step for name, step in historical.items() if name not in check.REQUIRED}
    if not extra:
        return
    for patch in (mock.patch.object(check, 'NATIVE_STEPS', check.NATIVE_STEPS + tuple(extra.values())),
                  mock.patch.object(check, 'REQUIRED', check.REQUIRED + tuple(extra)),
                  mock.patch.dict(known_reds.NATIVE, extra)):
        patch.start()
        test.addCleanup(patch.stop)


def replay_browser_inventory(test, steps):
    """A receipt can contain both active and retired steps. Replay its exact names."""
    required = [name for name in steps if name.startswith("native-")]
    prior_browser_steps(test, *(name[7:] for name in required if name not in check.REQUIRED))
    test.assertLessEqual(set(steps), set(check.REQUIRED))
    test.assertLessEqual(set(required), set(known_reds.NATIVE))
