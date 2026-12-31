// Playwright runs this same function in each engine against the served module.
// Keep the clock and the two frame releases independent of browser scheduling.
export async function probeOpeningVisibility(module) {
  const { TopicOpeningTiming, OpeningVisibility } = typeof module === 'string' ? await import(module) : module;
  const results = {};
  const keys = ['visible_at_start', 'hidden_ms', 'cards_shown_ms'];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  async function sample(name, expected, {
    kind = 'switch', start = 10, installed = 5, state = 'visible', history = [],
    changes = [], card = 22, created = start, outcome, fenced, build = 'current', server = build, rollback,
  } = {}) {
    let now = installed, active = true, confirmed = build;
    const doc = { visibilityState: state };
    const perf = { now: () => now, timeOrigin: 5000, getEntriesByType: type =>
      type === 'navigation' ? [{ startTime: start }] : type === 'visibility-state' ? history : [] };
    const visibility = new OpeningVisibility(doc, { performance: perf,
      PerformanceObserver: { supportedEntryTypes: ['visibility-state'] } });
    const queue = [...changes];
    function advance(to) {
      while (queue.length && queue[0][0] <= to) {
        const [at, value] = queue.shift();
        doc.visibilityState = value;
        visibility.record(at, value);
      }
      now = to;
    }
    const frames = [], reports = [], later = [];
    advance(Math.max(installed, created));
    const timing = new TopicOpeningTiming(kind, { doc, perf, visibility, started: start, clock: () => now,
      Observer: null, paint: callback => frames.push(callback), later: callback => later.push(callback) });
    timing.modulesRan(null);
    timing.burstAnswered();
    if (card != null) {
      advance(card);
      timing.cardsShown();
      advance(card + 1);
      timing.cardsShown();
      check(frames.length === 1, name + ': duplicate first frame');
    }
    advance(25);
    timing.finish({ messageCount: 1, build, serverBuild: server, confirmedBuild: () => confirmed,
      current: () => active, outcome, send: row => reports.push(row) });
    const pending = later.shift()();
    if (card != null) {
      advance(30);
      frames.shift()();
      await Promise.resolve();
      check(!reports.length && frames.length === 1, name + ': must wait for frame two');
      if (fenced) active = false;
      if (rollback) confirmed = 'rolled-back';
      advance(50);
      frames.shift()();
      advance(55);
    }
    await pending;
    check(!frames.length && !later.length, name + ': pending work');
    check(reports.length === (fenced ? 0 : 1), name + ': unexpected report count');
    if (fenced) { results[name] = 'discarded'; return; }
    const [row] = reports;
    const first = card == null || outcome ? null : 50 - start;
    check(row.ready_ms === (outcome ? null : 25 - start) && row.first_card_ms === first &&
      row.elapsed_ms === (first ?? 25 - start), name + ': raw timing changed');
    if (outcome) check(row.topic_id === null && row.outcome === outcome, name + ': failed destination');
    if (!expected) {
      check(keys.every(key => !(key in row)), name + ': incompatible keys sent');
      results[name] = 'omitted';
    } else {
      const actual = keys.map(key => row[key]);
      check(expected.every((value, i) => actual[i] === value), name + ': ' + JSON.stringify(actual));
      results[name] = actual;
    }
  }
  await sample('visible switch without cache', [true, 0, 12]);
  await sample('zero offset', [true, 0, 0], { card: 10 });
  await sample('hidden start', [false, 7, 12], { state: 'hidden', changes: [[17, 'visible']] });
  await sample('switch preflight', [false, 4, 12], { created: 19, changes: [[7, 'hidden'], [14, 'visible']] });
  await sample('several intervals', [true, 18, 12], { changes: [
    [6, 'hidden'], [9, 'visible'], [12, 'hidden'], [16, 'visible'], [18, 'hidden'], [25, 'visible'],
    [43, 'hidden'], [52, 'visible']] });
  await sample('hidden after ready', [true, 16, 12], { changes: [[34, 'hidden']] });
  await sample('hidden after frame two', [true, 0, 12], { changes: [[51, 'hidden']] });
  await sample('cold history', [false, 14, 22], { kind: 'cold', start: 0, installed: 20,
    history: [{ name: 'hidden', startTime: 0 }, { name: 'visible', startTime: 14 }] });
  await sample('cold gap', [null, null, 22], { kind: 'cold', start: 0, installed: 20 });
  await sample('unobserved change', [true, null, 22], { kind: 'cold', start: 0, installed: 20,
    state: 'hidden', history: [{ name: 'visible', startTime: 0 }] });
  await sample('missing interval', [true, null, 12], { changes: [[26, null], [29, 'visible']] });
  await sample('history evicted', [true, null, 12], {
    changes: Array.from({ length: 70 }, (_, i) => [26 + i / 4, i % 2 ? 'visible' : 'hidden']) });
  await sample('no card', [true, null, null], { card: null });
  await sample('refused', [true, null, null], { card: null, outcome: 'refused' });
  await sample('session fenced between frames', null, { fenced: true });
  await sample('older server', null, { server: 'old' });
  await sample('unknown server', null, { server: null });
  await sample('unversioned', null, { build: 'unversioned' });
  await sample('rollback during paint', null, { rollback: true });
  await sample('cold rollback', null, { kind: 'cold', rollback: true });
  return results;
}
