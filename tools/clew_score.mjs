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
  assert(differences.length >= 13 && differences.length <= 15);
  const positive = differences.filter(n => n > 0).length;
  const delta = median(differences);
  return {positive, delta, spread: duration(spread), slower: positive >= Math.ceil(4 * differences.length / 5) && delta > spread};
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

// Keep the peak even if the anchor comes back. Only the same fold button
// appears in two actions. Add the signed endpoints to exclude deliberate
// scrolling between actions without forgiving repeated small shifts.
function anchorMotion({folds, updates}) {
  const actions = {open:folds[0], refold:folds[1], typing:updates[0], reading:updates[1]};
  const peaks = {}, lost = [];
  for (const [name, action] of Object.entries(actions)) {
    if (action.lostAnchor) lost.push(name);
    else {
      assert(Number.isFinite(action.shift) && action.shift >= 0, 'Missing or invalid anchor peak');
      assert(Number.isFinite(action.endOffset) && Math.abs(action.endOffset) <= action.shift,
        'Missing or invalid final anchor offset');
    }
    peaks[name] = action.shift ?? null;
  }
  const buttonDrift = folds.some(r => r.lostAnchor) ? null : Math.abs(folds[0].endOffset + folds[1].endOffset);
  const moved = lost.length > 0 || buttonDrift > 0.5 || Object.values(peaks).some(v => v > 0.5);
  return {peaks, buttonDrift, lost, moved};
}

function anchorReport(rows) {
  return rows.filter(r => !r.pageFailure).map(({topic, pair, arm, side, probe}) =>
    ({topic, pair, arm, side, ...anchorMotion(probe)}));
}

function validateTyping(probe) {
  const {kind, reason, key, before, after} = probe.typingFailure;
  assert.equal(kind, 'typing');
  assert(['hidden','lost','changed','unexpected','missing'].includes(reason));
  assert(Number.isSafeInteger(key) && key >= 1 && key <= probe.keys.length);
  for (const r of [before, after]) {
    assert([r.x,r.y,r.width,r.height].every(Number.isFinite) && r.width >= 0 && r.height >= 0);
    assert(typeof r.connected === 'boolean' && typeof r.focused === 'boolean' && typeof r.visibility === 'string');
  }
  if (reason === 'missing') assert.equal(probe.keys[key - 1].missing, true);
  if (reason === 'hidden') {
    const {x,y,width,height,connected,visibility} = after;
    assert(!connected || visibility !== 'visible' || !width || !height ||
      x >= probe.viewport[0] || y >= probe.viewport[1] || x + width <= 0 || y + height <= 0);
  }
}

export function metrics(row, timed = true) {
  const p = row.probe;
  assert(!row.error && !p.fault && !p.hidden && p.committed, row.error || p.fault || 'Incomplete or hidden case');
  const failure = row.pageFailure;
  const typing = p.typingFailure;
  if (typing !== undefined) {
    assert(typing && timed && ['dry','compare'].includes(row.mode) && failure === undefined);
    validateTyping(p);
  }
  const terminal = failure && row.side === 'clew';
  if (failure !== undefined) {
    assert(failure && timed && ['dry','compare'].includes(row.mode));
    assert.equal(p.hidden, false);
    assert.equal(p.committed, true);
    assert.equal(failure.kind, 'composer');
    assert(duration(failure.waitMs) >= 11000);
    const short = value => typeof value === 'string' && [...value].length <= 300;
    assert(short(failure.notice));
    if (terminal) {
      // Clew reports failed openings without a topic or card times. The
      // probe still saw the target feed, its frame and a committed switch.
      assert.equal(p.record.outcome, 'failed');
      assert.equal(p.record.page, 'clew');
      assert.equal(p.record.messages, 0);
      for (const key of ['first_card_ms','cards_shown_ms','hidden_ms','burst_ms','ready_ms']) {
        assert.equal(p.record[key], null);
      }
    } else {
      assert.equal(row.side, 'today');
      assert(short(failure.saveState) && typeof failure.retryVisible === 'boolean');
    }
    assert(row.scriptedKeys === 0 && p.ready == null && !p.scrollResult && !p.keys.length && !p.folds.length && !p.updates.length);
  }
  if (!terminal) assert.equal(p.record.outcome, undefined);
  assert.equal(p.record.topic_id, terminal ? null : row.topic);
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
  assert(p.press <= p.answer && p.answer <= p.shown, 'Missing or out-of-order marks');
  for (const mark of [p.press, p.answer, p.shown]) duration(mark);
  if (!failure && !p.keys[0]?.missing) assert(duration(p.ready) >= p.answer, 'Missing or out-of-order reply mark');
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
    if (!terminal) {
      assert.equal(p.record.hidden_ms, 0);
      duration(p.record.cards_shown_ms);
      duration(p.record.first_card_ms);
    }
    assert.deepEqual(row.topics, counts);
  }
  assert.deepEqual(row.weight, weight(row.resources, row.side, row.build));
  assert.deepEqual(row.finalResources.slice(0,row.resources.length), row.resources);
  weight(row.finalResources, row.side, row.build);
  const opening = duration(p.shown - p.answer);
  if (failure) return {clock, opening};
  const scroll = p.scrollResult;
  assert(scroll.duration >= 5000 && scroll.moved > 0 && scroll.frames.length > 0, 'No five-second scroll');
  assert(p.folds.every(r => r.sameButton === true), 'Fold identity changed');
  assert.deepEqual(p.folds.map(r => r.open), [true,false]);
  assert.deepEqual(p.updates.map(r => r.typing), [true,false]);
  assert(p.folds.every(r => r.settled) && p.updates.every(r => r.settled), 'Unsettled anchor');
  assert.equal(p.keys.length, row.scriptedKeys, 'Each scripted key needs one input or a recorded miss');
  assert(p.keys.length >= 83 && p.keys.length <= 183, 'Incomplete typing sequence');
  const keys = p.keys.map(k => {
    if (!k.missing) {
      assert(duration(k.input) >= duration(k.start), 'Invalid input interval');
      return duration(k.ms);
    }
    assert(typing && k.missing === true && k.ms == null && k.input == null && duration(k.end) >= duration(k.start));
    return null;
  });
  const last = p.keys.at(-1);
  const second = p.keys[63];
  assert(p.updates[0].answer >= (second.missing ? second.end : second.input) &&
    p.updates[0].answer <= (last.missing ? last.end : last.start + last.ms), 'Reply missed typing interval');
  const values = {
    liveReading: duration(p.updates[1].ms),
    open: duration(p.folds[0].ms), refold: duration(p.folds[1].ms),
    longFrames: scroll.frames.filter(n => duration(n) > 33).length,
  };
  // Readiness measures the first matching input. Keep it only if that
  // input was usable. The other typing lines need the whole sequence.
  if (!p.keys[0].missing && typing?.key !== 1) values.ready = duration(p.ready - p.press);
  const liveTyping = duration(p.updates[0].ms);
  if (!typing) Object.assign(values, {
    foldedTyping: median(keys.slice(1, 31)), openTyping: median(keys.slice(31, 61)), liveTyping,
  });
  return {values, clock, opening, moved:anchorMotion(p).moved};
}

// Only call on validated rows, after the browser closed and its row was
// appended. Count incidents, including two failures from the same pair.
export function composerReport(rows) {
  const pageFailures = [];
  const pageFailureCounts = {A:0, B:0};
  const casesByArm = {A:0, B:0};
  const incidents = new Map();
  const held = [];
  const failures = new Set();
  for (const {topic,pair,arm,side,pageFailure:composer,probe} of rows) {
    const pageFailure = composer ?? probe.typingFailure;
    casesByArm[arm]++;
    if (!pageFailure) continue;
    pageFailures.push({...pageFailure, topic, pair, arm, side});
    pageFailureCounts[arm]++;
    if (side === 'clew' && pageFailure.kind === 'typing') failures.add(topic + ' typing');
    const total = (incidents.get(topic) ?? 0) + 1;
    incidents.set(topic, total);
    if (total === 3) held.push(topic + ' reached three composer or typing failures');
  }
  return {pageFailures, pageFailureCounts, casesByArm, held, failures:[...failures]};
}

export function composerStop(rows) {
  const status = composerReport(rows);
  if (!status.held.length) return null;
  const {mode,engine,checkout,harness} = rows[0];
  return {mode, engine, checkout, harness, verdict:'held', stopped:true, cases:rows.length, anchors:anchorReport(rows), ...status};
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
    assert.equal(baseline.verdict, 'calibration', 'Resolve the held calibration before comparing');
    assert.deepEqual(id, baseline.identity, 'Calibration engine, viewport, samples or harness differ');
  }
  const report = {mode: first.mode, quiet:first.quiet, identity:id, builds:first.builds, checkout:first.checkout, topics:{}, ...composerReport(rows)};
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
    // Count only pairs where both arms supplied this particular measure.
    const complete = pairs.filter(({A,B}) => A.values && B.values);
    for (const line of ['ready','foldedTyping','openTyping','liveTyping','liveReading','open','refold','longFrames']) {
      const diffs = complete.filter(({A,B}) => line in A.values && line in B.values)
        .map(({A,B}) => B.values[line] - A.values[line]);
      if (diffs.length < 13) {
        stats[line] = {pairs:diffs.length, held:true};
        report.held.push(topic + ' ' + line + ' fewer than 13 complete pairs');
        continue;
      }
      stats[line] = {pairs:diffs.length, ...(baseline ? compare(diffs, baseline.topics[topic].stats[line].spread) :
        {spread: median(diffs.map(Math.abs))})};
      if (stats[line].slower) report.failures.push(topic + ' ' + line);
    }
    const onTime = pairs.filter(({B}) => B.opening <= 300).length;
    // Movement is a property of B, even if A's composer failed.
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
    if (!baseline) {
      const spread = median(pairs.map(({A,B}) => Math.abs(B.opening - A.opening)));
      report.topics[topic].openingSpreadMs = spread;
      if (spread > 30) report.held.push(topic + ' opening spread exceeds 30 ms');
    }
  }
  report.anchors = anchorReport(rows);
  report.verdict = report.held.length ? 'held' : !baseline ? 'calibration' : first.engine !== 'safari' ? 'diagnostic' :
    report.failures.length ? 'fail' : 'pass';
  return report;
}
