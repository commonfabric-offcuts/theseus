import assert from 'node:assert/strict';
import {quietSettings, validWindow} from './clew_quiet.mjs';
import {weight} from './clew_probe.mjs';

export const topics = ['harbor', 'orchard', 'trail'];
export const counts = {harbor: 11230, orchard: 49, trail: 125};
export const order = pair => pair % 2 ? ['A', 'B'] : ['B', 'A'];

function duration(value) {
  assert(Number.isFinite(value) && value >= 0, 'Invalid clock sample');
  return value;
}

function median(values) {
  assert(values.length > 0 && values.every(Number.isFinite), 'Empty or non-numeric sample');
  const sorted = [...values].sort((a,b) => a-b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function compare(differences, spread) {
  assert.equal(differences.length, 15);
  const positive = differences.filter(n => n > 0).length;
  const delta = median(differences);
  return {positive, delta, spread: duration(spread), slower: positive >= 12 && delta > spread};
}

// Convert the opening record to this document's performance clock. The
// product rounds the absolute switch start to the nearest millisecond.
function calibration(p) {
  const reads = p.record.reads.filter(r => r.view === 'topic_opening');
  assert.equal(reads.length, 1, 'Cannot align multiple or missing opening reads');
  const end = duration(p.record.started_ms) - duration(p.timeOrigin) + duration(reads[0].end_ms);
  assert(end >= p.press - 0.5 && end <= p.shown + 0.5, 'Record falls outside this opening');
  const recordToFrame = Math.max(0, p.shown - end);
  return {markMinusRead: p.answer - end, recordToFrame,
    thresholdDiffers: (p.shown - p.answer <= 300) !== (recordToFrame <= 300)};
}

export function metrics(row, timed = true) {
  const p = row.probe;
  assert(!row.error && !p.fault && !p.hidden && p.committed, row.error || p.fault || 'Incomplete or hidden case');
  assert.equal(p.record.topic_id, row.topic);
  assert.equal(p.record.kind, 'topic_open');
  assert.equal(p.record.opening, 'switch');
  assert.equal(p.record.browser, row.engine === 'safari' ? 'webkit' : 'chromium');
  assert(row.builds.today && row.builds[row.side]);
  assert.equal(row.builds[row.side], row.build);
  if (row.side === 'clew') assert.notEqual(row.builds.clew, row.builds.today);
  assert.equal(p.record.build, row.build);
  assert(p.maxCards > 0 && p.maxCards <= 300 && p.returned > 0 && p.returned <= 300, 'Outside normal history size');
  assert([p.loaded, p.maxLoaded, p.samples].every(n => Number.isSafeInteger(n) && n > 0) &&
    p.loaded <= p.maxLoaded && p.maxLoaded <= 300 && p.samples > 1, 'Missing or excessive working set');
  if (row.mode === 'stress') assert.equal(p.stressRecords, 5700);
  else assert.equal(p.stressRecords, undefined);
  assert(p.press <= p.answer && p.answer <= p.shown && p.ready >= p.answer, 'Missing or out-of-order marks');
  for (const mark of [p.press, p.answer, p.shown, p.ready]) duration(mark);
  const clock = calibration(p);
  if (timed) {
    const {maxBusyPercent, waitSeconds} = row.quiet;
    assert.deepEqual(row.quiet, quietSettings(maxBusyPercent, waitSeconds));
    const {samples, waitedMs} = row.preflight;
    assert(validWindow(row.preflight.sampleMs) && Number.isSafeInteger(samples) && samples > 0 && samples * row.quiet.sampleSeconds <= waitSeconds &&
      duration(waitedMs) <= waitSeconds * 1000 && waitedMs >= row.preflight.sampleMs, 'Invalid preflight interval');
    assert(duration(row.preflight.busyPercent) < maxBusyPercent, 'Machine not quiet before case');
    // Record the case including its browser work. Only preflight gates it.
    assert(duration(row.busyPercent) <= 100, 'Invalid busy percentage');
    duration(row.before);
    duration(row.after);
    assert.equal(p.record.visible_at_start, true);
    assert.equal(p.record.hidden_ms, 0);
    duration(p.record.cards_shown_ms);
    duration(p.record.first_card_ms);
    assert.deepEqual(row.topics, counts);
  }
  const scroll = p.scrollResult;
  assert(scroll.duration >= 5000 && scroll.moved > 0 && scroll.frames.length > 0, 'No five-second scroll');
  assert(p.folds.every(r => r.sameButton === true), 'Fold identity changed');
  assert.deepEqual(p.folds.map(r => r.open), [true,false]);
  assert.deepEqual(p.updates.map(r => r.typing), [true,false]);
  assert(p.folds.every(r => r.settled) && p.updates.every(r => r.settled), 'Unsettled anchor');
  assert(p.keys.length >= 83 && p.keys.length <= 183, 'Incomplete typing sequence');
  const keys = p.keys.map(k => duration(k.ms));
  assert(p.updates[0].answer >= p.keys[63].input && p.updates[0].answer <= p.keys.at(-1).start + keys.at(-1),
    'Reply missed typing interval');
  assert.deepEqual(row.weight, weight(row.resources, row.side, row.build));
  assert.deepEqual(row.finalResources.slice(0,row.resources.length), row.resources);
  weight(row.finalResources, row.side, row.build);
  const values = {
    ready: duration(p.ready - p.press),
    foldedTyping: median(keys.slice(1, 31)), openTyping: median(keys.slice(31, 61)),
    liveTyping: duration(p.updates[0].ms), liveReading: duration(p.updates[1].ms),
    open: duration(p.folds[0].ms), refold: duration(p.folds[1].ms),
    longFrames: scroll.frames.filter(n => duration(n) > 33).length,
  };
  return {values, clock, opening: duration(p.shown - p.answer),
    moved: [...p.folds,...p.updates].some(r => r.lostAnchor || r.shift !== 0)};
}

// A is always today's page. B is a fresh copy of today for calibration.
export function score(rows, baseline = null) {
  assert.equal(rows.length, 90, 'Need 15 complete pairs on each topic');
  const first = rows[0];
  assert(['safari','chromium'].includes(first.engine));
  assert.equal(first.mode, baseline ? 'compare' : 'dry');
  const identity = ({engine, version, shape, probe, harness, machine}) =>
    ({engine, version, shape, viewport:probe.viewport, harness, machine});
  assert(first.machine && first.harness && first.shape && first.version && first.checkout && first.build);
  const seen = new Set();
  const id = identity(first);
  if (baseline) {
    assert.equal(baseline.mode, 'dry');
    assert.deepEqual(first.quiet, baseline.quiet, 'Calibration quiet settings differ');
    assert.equal(first.builds.today, baseline.builds.today, 'Calibration uses a different current page');
    assert.equal(baseline.verdict, 'calibration', 'Resolve the calibration clock disagreement');
    assert.deepEqual(id, baseline.identity, 'Calibration engine, viewport, samples or harness differ');
  }
  const report = {mode: first.mode, quiet:first.quiet, identity:id, builds:first.builds, checkout:first.checkout, topics:{}, failures:[], held:[]};
  let cursor = 0;
  for (const topic of topics) {
    const pairs = [];
    for (let i = 1; i <= 15; ++i) {
      const pair = {};
      for (const arm of order(i)) {
        const row = rows[cursor++];
        assert.deepEqual([row.topic,row.pair,row.arm,row.side], [topic,i,arm,baseline && arm === 'B' ? 'clew' : 'today']);
        assert.deepEqual(row.builds, first.builds);
        assert.equal(row.mode, first.mode);
        assert.deepEqual(row.quiet, first.quiet, 'Quiet settings changed during run');
        assert.equal(row.checkout, first.checkout);
        assert.deepEqual(identity(row), id);
        const openingId = row.probe.record.id;
        assert(openingId && !seen.has(openingId), 'Repeated or missing opening record');
        seen.add(openingId);
        pair[arm] = metrics(row);
      }
      pairs.push(pair);
    }
    const stats = {};
    for (const line of Object.keys(pairs[0].A.values)) {
      const diffs = pairs.map(({A,B}) => B.values[line] - A.values[line]);
      stats[line] = baseline ? compare(diffs, baseline.topics[topic].stats[line].spread) :
        {spread: median(diffs.map(Math.abs))};
      if (stats[line].slower) report.failures.push(topic + ' ' + line);
    }
    const onTime = pairs.filter(({B}) => B.opening <= 300).length;
    const moved = pairs.filter(({B}) => B.moved).length;
    if (baseline && onTime < 13) report.failures.push(topic + ' first frame');
    if (baseline && moved) report.failures.push(topic + ' reading shift');
    const group = rows.filter(r => r.topic === topic);
    const weights = {};
    for (const arm of ['A','B']) {
      const list = group.filter(r => r.arm === arm);
      weights[arm] = Object.fromEntries(['scripts', 'styles'].map(name => [name,
        {bytes:median(list.map(r => r.weight[name].bytes)), requests:median(list.map(r => r.weight[name].requests))}]));
    }
    const clocks = pairs.flatMap(({A,B}) => [A.clock, B.clock]);
    const gaps = clocks.map(c => c.markMinusRead);
    const calibration = {medianGap: median(gaps), minGap: Math.min(...gaps), maxGap: Math.max(...gaps),
      thresholdDifferences: clocks.filter(c => c.thresholdDiffers).length};
    const recordOnTime = pairs.filter(({B}) => B.clock.recordToFrame <= 300).length;
    if (calibration.thresholdDifferences) report.held.push(topic + ' opening clocks disagree at 300 ms');
    report.topics[topic] = {onTime, recordOnTime, moved, weights, stats, calibration};
    if (!baseline) report.topics[topic].openingSpreadMs = median(pairs.map(({A,B}) => Math.abs(B.opening - A.opening)));
  }
  report.verdict = report.held.length ? 'held' : !baseline ? 'calibration' : first.engine !== 'safari' ? 'diagnostic' :
    report.failures.length ? 'fail' : 'pass';
  return report;
}
