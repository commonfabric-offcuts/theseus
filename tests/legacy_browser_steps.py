"""Mode definitions for tests that replay receipts from earlier Checks plans."""

from unittest import mock

from tools import known_reds, release_check as check


def prior_browser_steps(test, *names):
    """Add only the fixture's historical modes for the lifetime of one test."""
    def step(name):
        standalone = {'compose': check.COMPOSE, 'card-marks': check.CARD_MARKS,
                      'fence-copy': check.FENCE_COPY, 'openings': 'tests/reader_openings_native.mjs'}
        if name in standalone:
            return check.NativeStep(name, standalone[name], (), 'native.json')
        if name == 'reader':
            return check.NativeStep(name, check.READER, (), 'results.json')
        if name.startswith('reader-'):
            return check.NativeStep(name, check.READER, ('--' + name[7:],), 'results.json')
        if name.startswith('webkit-'):
            return check.NativeStep(name, check.WEBKIT, ('--' + name[7:],), 'native.json')
        return check.NativeStep(name, check.PERSISTENCE, ('--' + name,), 'native.json')

    extra = {'native-' + name: step(name) for name in names if 'native-' + name not in check.REQUIRED}
    if not extra:
        return
    for patch in (mock.patch.object(check, 'NATIVE_STEPS', check.NATIVE_STEPS + tuple(extra.values())),
                  mock.patch.object(check, 'REQUIRED', check.REQUIRED + tuple(extra)),
                  mock.patch.dict(known_reds.NATIVE, extra)):
        patch.start()
        test.addCleanup(patch.stop)
