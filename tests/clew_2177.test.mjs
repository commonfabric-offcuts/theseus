import test from 'node:test';
import assert from 'node:assert/strict';
import {busyPercent, quietSettings, waitForQuiet} from '../tools/clew_quiet.mjs';
import {weight} from '../tools/clew_probe.mjs';
import {order, compare, composerStop, score, counts, metrics, topics} from '../tools/clew_score.mjs';

const builds = {today:'stamp',clew:'separate'};
const assets = side => [
  {path:'/b/' + builds[side] + '/app.mjs', stamp:builds[side], bytes:81},
  ...(side === 'today' ? [{path:'/b/stamp/startup-app.mjs', stamp:'stamp', bytes:99}] : []),
  {path:'/b/' + builds[side] + '/page.css', stamp:builds[side], bytes:12},
];
const series = (mode, engine = 'safari') => topics.flatMap(topic =>
  Array.from({length:15}, (_, i) => i + 1).flatMap(pair => order(pair).map(arm => {
    const side = mode === 'compare' && arm === 'B' ? 'clew' : 'today';
    const resources = assets(side);
    const update = {settled:true, shift:0, endOffset:0, ms:40, answer:6500};
    return {mode, pair, arm, side, engine, topic, scriptedKeys:83,
      quiet:quietSettings(), preflight:{busyPercent:5, samples:1, sampleMs:3000, waitedMs:3000}, busyPercent:35, version:'26', checkout:'abc', harness:'def',
      build:builds[side], builds:{...builds}, machine:'machine', shape:'random', topics:counts, before:1, after:1, resources, finalResources:[...resources], weight:weight(resources, side, builds[side]),
      probe:{
        timeOrigin:1000, press:0, answer:20, shown:320, ready:500 + (arm === 'B' ? 3 : 0), maxCards:300, returned:10, loaded:10, maxLoaded:40, samples:50,
        hidden:false, committed:true, viewport:[1280,800,1],
        record:{id:[topic,pair,arm].join('-'), started_ms:1010, topic_id:topic, build:builds[side], kind:'topic_open', opening:'switch', visible_at_start:true,
          hidden_ms:0, first_card_ms:20, cards_shown_ms:25, reads:[{view:'topic_opening', end_ms:10}],
          browser:engine === 'safari' ? 'webkit' : 'chromium'},
        scrollResult:{duration:5000, moved:1000, frames:[33,34,16]},
        keys:Array.from({length:83}, (_, j) => ({ms:20, start:500 + j*90, input:501+j*90})),
        folds:[{...update,sameButton:true,open:true},{...update,sameButton:true,open:false}],
        updates:[{...update,typing:true},{...update,typing:false}],
      }};
  })));

test('2177 reject the wrong bundle on either page and missing or unmeasured styles', () => {
  assert.throws(() => weight(assets('today'), 'clew'), /startup-app/);
  assert.throws(() => weight(assets('clew'), 'today'), /startup-app/);
  assert.throws(() => weight(assets('today').slice(0,2), 'today', 'stamp'), /sizes/);
  assert.throws(() => weight([...assets('today'),{path:'/extra.css',bytes:0,stamp:'stamp'}], 'today', 'stamp'), /sizes/);
  assert.deepEqual(weight(assets('today'), 'today', 'stamp').styles, {requests:1,bytes:12});
});

test('2177 accept content URLs only on today, still checking every build and late startup request', () => {
  const files = assets('today');
  files[0].path = '/c/app.6298098517d3.mjs';
  files[1].path = '/c/startup-app.de8d4caf37da.mjs';
  const weigh = () => weight(files, 'today', builds.today);
  assert.deepEqual(weigh(), weight(assets('today'), 'today', builds.today));
  for (const file of files) {
    file.stamp = builds.clew;
    assert.throws(weigh, /build/);
    file.stamp = builds.today;
    const path = file.path;
    file.path = path.replace('/b/stamp/', '/b/stale/').replace(/[a-f0-9]{12}/, 'too-short');
    assert.throws(weigh, /build|startup-app/);
    file.path = path;
  }
  assert.throws(() => weight([files[0], {...files[1], path:'/other/startup-app.mjs'}, files[2]], 'today', builds.today), /startup-app/);
  const row = series('compare')[1];
  row.finalResources.push({...files[1], stamp:builds.clew});
  assert.throws(() => metrics(row), /startup-app/);
  assert.throws(() => weight([{...files[0], stamp:builds.clew}, assets('clew')[1]], 'clew', builds.clew), /build/);
});

test('2177 both conditions matter, including the strict spread boundary and ties', () => {
  const diffs = n => Array.from({length:15}, (_,i) => i < n ? 4 : 0);
  assert.equal(compare(diffs(11), 3).slower,false);
  assert.equal(compare(diffs(12), 4).slower,false);
  assert.equal(compare(diffs(12), 3).slower,true);
  assert.equal(compare(diffs(12).slice(0, 13), 3).slower, true);
  assert.throws(() => compare(diffs(12).slice(0, 12), 3));
});

test('2177 calibrate spread with unsigned differences, check each topic, report Chromium only', () => {
  const reference = series('dry');
  reference[1].probe.ready = 497;
  const dry = score(reference);
  assert.equal(dry.topics.harbor.stats.ready.spread,3);
  assert.equal(dry.verdict,'calibration');
  const checks = series('compare');
  const b = checks.filter(r => r.arm === 'B');
  for (const r of b.slice(0,2)) r.probe.shown++;
  assert.equal(score(checks, dry).verdict, 'pass');
  b[2].probe.shown++;
  b[15].probe.updates[1].shift = 0.50001;
  b[31].probe.folds[0].lostAnchor = true;
  for (const r of b.slice(30,42)) r.probe.ready++;
  const result = score(checks,dry);
  assert.equal(result.verdict, 'fail');
  assert.deepEqual(result.failures,['harbor first frame','orchard reading shift','trail ready','trail reading shift']);
  assert.equal(score(series('compare','chromium'),score(series('dry','chromium'))).verdict,'diagnostic');
});

test('2177 retain raw peaks and reject cumulative drift of the same button', () => {
  const rows = series('compare');
  const baseline = score(series('dry'));
  for (const row of rows.slice(0,2)) {
    const {folds,updates} = row.probe;
    for (const action of [...folds,...updates]) Object.assign(action,{shift:0.5,endOffset:0.5});
    folds[1].endOffset = -0.5;
    assert.equal(metrics(row).moved, false);
    folds[1].endOffset = 0.5;
    assert.equal(metrics(row).moved, true);
    folds[1].endOffset = 0;
    assert.equal(metrics(row).moved, false);
  }
  const {folds, updates} = rows[1].probe;
  const report = () => score(rows, baseline);
  assert.equal(report().verdict, 'pass');
  folds[1].endOffset = 0.5;
  assert.equal(report().anchors[1].buttonDrift, 1);
  assert.deepEqual(report().failures, ['harbor reading shift']);
  folds[1].endOffset = -0.5;
  for (const action of [...folds,...updates]) {
    action.shift = 0.71875;
    assert.equal(metrics(rows[1]).moved, true, 'a transient excursion counts');
    action.shift = 0.5;
  }
  updates[0].shift = 0.71875;
  assert.deepEqual(report().anchors[1].peaks, {open:0.5,refold:0.5,typing:0.71875,reading:0.5});
  assert.equal(report().anchors[1].buttonDrift, 0);
  updates[0].shift = 0.5;
  updates[0].lostAnchor = true;
  assert.deepEqual(report().anchors[1].lost,['typing']);
  assert.equal(report().verdict, 'fail');
  delete updates[0].lostAnchor;
  for (const invalid of [undefined, NaN, Infinity, -0.51, null]) {
    folds[0].endOffset = invalid;
    assert.throws(() => metrics(rows[1]), /final anchor offset/);
  }
});

test('2177 refuse incomplete, contaminated or reordered measurements', () => {
  const cases = series('dry');
  assert.equal(metrics(cases[0]).values.longFrames,1);
  assert.throws(() => score(cases.slice(0,-1)));
  assert.throws(() => score([cases[1],cases[0],...cases.slice(2)]));
  for (const change of [
    r => delete r.probe.loaded, r => r.probe.maxLoaded = 301, r => r.probe.samples = 1,
    r => r.probe.folds[1].sameButton = false, r => r.probe.updates[0].answer = r.probe.keys[63].input - 1,
    r => r.builds.today = 'unrelated', r => r.after = -1, r => r.preflight.busyPercent = 15,
    r => r.busyPercent = 101, r => r.preflight.samples = 0, r => r.preflight.sampleMs = 12000, r => r.preflight.waitedMs = 65000, r => r.quiet.waitSeconds = 30, r => r.probe.hidden = true, r => r.probe.returned = 301,
    r => delete r.probe.record.visible_at_start, r => r.probe.record.hidden_ms = 1, r => r.probe.keys.pop(),
    r => r.probe.record.reads = [], r => r.probe.committed = false, r => r.probe.fault = 'input lost',
    r => r.probe.updates[0].answer = 50000, r => r.probe.folds[0].settled = false,
    r => r.probe.record.cards_shown_ms = null, r => r.probe.record.build = 'mismatch',
    r => r.before = null, r => r.probe.answer = null, r => r.machine = 'other',
    r => r.probe.record.id = cases[0].probe.record.id, r => r.probe.record.reads.push(r.probe.record.reads[0]),
    r => r.probe.timeOrigin = null, r => r.probe.record.started_ms = 12000,
    r => r.shape = 'other', r => r.harness = 'other', r => r.probe.viewport = [320,700,2],
  ]) {
    const bad = structuredClone(cases[2]);
    change(bad);
    assert.throws(() => score([...cases.slice(0,2), bad, ...cases.slice(3)]), String(change));
  }
});

test('2177 report a different 300 ms classification from the same opening record', () => {
  const rows = series('dry');
  rows[0].probe.record.reads[0].end_ms = 8;
  assert.deepEqual(metrics(rows[0]).clock, {markMinusRead:2, recordToFrame:302, thresholdDiffers:true});
  assert.deepEqual(score(rows).topics.harbor.calibration,
    {medianGap:0, minGap:0, maxGap:2, thresholdDifferences:1});
  const other = series('compare');
  for (const row of other) row.machine = 'second';
  const held = score(rows);
  assert.equal(held.verdict,'held');
  assert.throws(() => score(other, held), /held calibration/);
  assert.throws(() => score(other, score(series('dry'))), /Calibration/);
});

test('2177 reject late startup requests even after 250 resources and check each entry stamp', () => {
  const row = series('compare')[1];
  assert.equal(row.side,'clew');
  assert.equal(metrics(row).opening,300);
  row.finalResources.push(...Array(250).fill(row.resources[0]), assets('today')[1]);
  assert.throws(() => metrics(row), /startup-app/);
  assert.throws(() => weight(assets('clew'), 'clew', builds.today), /build/);
});

test('2177 reject another current-page calibration and hold a 15 vs 12 split at 300 ms', () => {
  const checks = series('compare');
  const dry = score(series('dry'));
  const previous = series('dry');
  for (const row of previous) {
    row.builds.today = row.build = row.probe.record.build = 'previous';
    for (const asset of row.resources) {
      asset.stamp = row.build;
      asset.path = asset.path.replace('/stamp/', '/previous/');
    }
    if (row.arm === 'B') row.probe.ready += 40;
  }
  assert.throws(() => score(checks,score(previous)), /different current page/);
  for (const row of checks.filter(r => r.side === 'clew').slice(0,3)) row.probe.record.reads[0].end_ms -= 2;
  const report = score(checks,dry);
  assert.equal(report.topics.harbor.onTime,15);
  assert.equal(report.topics.harbor.recordOnTime,12);
  assert.equal(report.verdict,'held');
  assert.deepEqual(report.held,['harbor opening clocks disagree at 300 ms']);
});

const cpu = (user, idle, sys = 0, nice = 0, irq = 0) => ({times:{user, idle, sys, nice, irq}});

test('2177 count busy ticks across every core, including system, nice and IRQ', () => {
  const before = [cpu(100,200), cpu(50,7)];
  assert.equal(busyPercent(before, [cpu(109,250,3,2,1), cpu(50,42)]), 15);
  assert.throws(() => busyPercent([], []));
  assert.throws(() => busyPercent(before, before.slice(1)));
  assert.throws(() => busyPercent(before, before));
  assert.throws(() => busyPercent(before, [cpu(99,300), cpu(250,207)]));
  assert.throws(() => busyPercent(before, [cpu(100,300), cpu(NaN,207)]));
});

function samples(values) {
  let elapsed = 0, user = 0, idle = 0;
  return {
    now: () => elapsed,
    read: () => [cpu(user, idle)],
    sleep: async ms => {
      assert.equal(ms, 3000);
      elapsed += ms;
      const busy = values.shift();
      assert.notEqual(busy, undefined, 'read beyond supplied samples');
      user += busy;
      idle += 100 - busy;
    },
  };
}

test('2177 refuse exactly 15%, take a new full sample and stop by the deadline with the last reading', async () => {
  const settings = quietSettings();
  assert.deepEqual(settings, {maxBusyPercent:15, waitSeconds:60, sampleSeconds:3});
  const pass = {};
  const start = await waitForQuiet(settings, pass, samples([15,90,14]));
  assert.deepEqual(pass, {busyPercent:14, samples:3, sampleMs:3000, waitedMs:9000});
  assert.deepEqual(start, [cpu(119,181)]);
  const stop = {};
  await assert.rejects(waitForQuiet(settings, stop, samples(Array(20).fill(15))), /15.000% busy/);
  assert.deepEqual(stop, {busyPercent:15, samples:20, sampleMs:3000, waitedMs:60000});
  const custom = {};
  await assert.rejects(waitForQuiet(quietSettings('10','6'), custom, samples([12,10,0])), /under 10% within 6 seconds/);
  assert.deepEqual(custom, {busyPercent:10, samples:2, sampleMs:3000, waitedMs:6000});
  const stalled = samples([2]);
  stalled.now = (() => { let time = 0; return () => time++ * 65000; })();
  await assert.rejects(waitForQuiet(settings, {}, stalled), /within 60 seconds/);
  for (const n of ['NaN', 0, -2, 101, Infinity]) assert.throws(() => quietSettings(n));
  for (const n of [0, 2, 4.5, Infinity, 'bad']) assert.throws(() => quietSettings(15,n));
});

test('2177 accept high in-case utilization and load, report line 1 spread separately, and bind both limits', () => {
  const rows = series('dry');
  for (const row of rows) {
    row.before = 2.5;
    row.after = 5.78;
    row.busyPercent = 100;
    if (row.topic === 'harbor' && row.arm === 'A') row.probe.shown += row.pair <= 7 ? 5 : 30;
  }
  const report = score(rows);
  assert.equal(report.verdict, 'calibration');
  assert.equal(report.topics.harbor.openingSpreadMs, 30);
  assert.equal(report.topics.trail.openingSpreadMs, 0);
  assert.deepEqual(report.quiet, quietSettings());
  for (const settings of [quietSettings(14,60),quietSettings(15,30)]) {
    const comparison = series('compare');
    for (const row of comparison) row.quiet = settings;
    assert.throws(() => score(comparison, report), /Calibration quiet settings differ/);
    for (const row of rows) row.quiet = settings;
    assert.deepEqual(score(rows).quiet, settings);
  }
});

test('2177 discard a delayed sample without extending the original deadline', async () => {
  // Nine idle seconds then three at 50% would appear to pass at 12.5%.
  const delayed = () => {
    const clock = samples([12.5,50,10]);
    const times = [0,12000,15000,18000];
    clock.now = () => times.shift();
    return clock;
  };
  const pass = {};
  await waitForQuiet(quietSettings(), pass, delayed());
  assert.deepEqual(pass, {busyPercent:10, samples:3, sampleMs:3000, waitedMs:18000, discardedMs:[12000]});
  const stop = {};
  await assert.rejects(waitForQuiet(quietSettings(15,15), stop, delayed()), /50.000% busy/);
  assert.deepEqual(stop, {busyPercent:50, samples:2, sampleMs:3000, waitedMs:15000, discardedMs:[12000]});
  const short = {};
  await assert.rejects(waitForQuiet(quietSettings(15,13), short, delayed()), /within 13 seconds/);
  assert.equal(short.sampleMs,12000);
  assert.equal(short.samples,1);
});

test('2177 count exactly 3000 through 3500 ms and log every short or late timer', async () => {
  const clock = samples([1,1,2,3]);
  const times = [0,2999,6500,10001,13501];
  clock.now = () => times.shift();
  const result = {};
  await waitForQuiet(quietSettings(), result, clock);
  assert.deepEqual(result, {busyPercent:3, samples:4, sampleMs:3500, waitedMs:13501,
    discardedMs:[2999,3501,3501]});
  const late = samples([1]);
  const ticks = [0,3001];
  late.now = () => ticks.shift();
  await assert.rejects(waitForQuiet(quietSettings(15,3), {}, late), /within 3 seconds/);
});

function composerFailure(row) {
  const p = row.probe;
  row.scriptedKeys = 0;
  delete p.ready;
  delete p.scrollResult;
  Object.assign(p, {keys:[], folds:[], updates:[]});
  row.pageFailure = {kind:'composer', waitMs:11009, notice:'Recovery is unavailable'};
  if (row.side === 'today') {
    Object.assign(row.pageFailure, {saveState:'Writing is disabled', retryVisible:true});
  } else {
    Object.assign(p.record, {page:'clew', outcome:'failed', messages:0, topic_id:null, first_card_ms:null,
      hidden_ms:null, cards_shown_ms:null, burst_ms:null, ready_ms:null});
  }
}

test('2177 keep every opening, drop both arms for later lines and disclose every composer failure', () => {
  const rows = series('compare');
  composerFailure(rows[1]);
  composerFailure(rows[2]);
  rows[1].probe.shown++;
  rows[2].probe.shown++;
  rows[3].probe.ready = 30000;
  const dry = score(series('dry'));
  const result = score(rows, dry);
  const harbor = result.topics.harbor;
  assert.equal(result.verdict, 'pass');
  assert.equal(harbor.onTime, 13);
  assert.equal(harbor.recordOnTime, 13);
  assert.equal(harbor.stats.ready.delta, 3);
  assert(Object.values(harbor.stats).every(line => line.pairs === 13));
  assert.equal(result.topics.orchard.stats.ready.pairs, 15);
  assert.deepEqual(result.pageFailureCounts, {A:0, B:2});
  assert.deepEqual(result.pageFailures, rows.slice(1,3).map(({topic,pair,arm,side,pageFailure}) =>
    ({topic,pair,arm,side,...pageFailure})));
  rows[5].probe.shown++;
  assert.deepEqual(score(rows,dry).failures,['harbor first frame']);
  composerFailure(rows[5]);
  const held = score(rows,dry);
  assert.equal(held.verdict,'held');
  assert.equal(held.held.length,9);
  assert.deepEqual(held.topics.harbor.stats.ready,{pairs:12,held:true});
  assert.equal(held.topics.harbor.onTime,12);
});

test('2177 judge movement on every completed Clew arm even when today cannot compose', () => {
  const dry = score(series('dry'));
  const rows = series('compare');
  composerFailure(rows[0]);
  const {folds,updates} = rows[1].probe;
  folds[0].shift = 1;
  const result = score(rows, dry);
  assert.equal(result.verdict, 'fail');
  assert.deepEqual(result.failures, ['harbor reading shift']);
  assert.equal(result.topics.harbor.moved, 1);
  assert.equal(result.anchors[0].side, 'clew');
  assert.equal(result.anchors[0].peaks.open, 1);
  assert.equal(result.anchors[0].moved, true);
  assert.equal(result.topics.harbor.onTime, 15);
  assert(Object.values(result.topics.harbor.stats).every(line => line.pairs === 14));
  folds[0].shift = 0.5;
  assert.equal(score(rows, dry).verdict, 'pass');
  for (const fold of folds) Object.assign(fold, {shift:0.5, endOffset:0.5});
  assert.equal(score(rows, dry).verdict, 'fail');
  folds[1].endOffset = -0.5;
  updates[1].lostAnchor = true;
  assert.equal(score(rows, dry).verdict, 'fail');
});

test('2177 reject a missing live keystroke hidden by a later extra key', () => {
  const rows = series('compare');
  const row = rows[1];
  // An extra x while awaiting the reply can legitimately make 84 strokes.
  ++row.scriptedKeys;
  row.probe.keys.push({...row.probe.keys.at(-1), start:7970, input:7971});
  const baseline = score(series('dry'));
  assert.equal(score(rows, baseline).verdict, 'pass');
  row.probe.keys.splice(65, 1);
  assert.equal(row.probe.keys.length, 83);
  assert.throws(() => score(rows, baseline), /Each scripted key/);
  delete row.scriptedKeys;
  assert.throws(() => metrics(row), /Each scripted key/);
});

test('2177 stop on the third incident for one topic even in the same pair, preserve partial counts', () => {
  for (const mode of ['dry','compare']) {
    const rows = series(mode);
    for (const index of [0,1,30,31,32]) composerFailure(rows[index]);
    assert.equal(composerStop(rows.slice(0,32)), null);
    const partial = composerStop(rows.slice(0,33));
    assert.equal(partial.cases,33);
    assert.equal(partial.verdict,'held');
    assert.equal(partial.stopped,true);
    assert.deepEqual(partial.casesByArm,{A:16,B:17});
    assert.deepEqual(partial.pageFailureCounts,{A:2,B:3});
    assert.deepEqual(partial.held,['orchard reached three composer or typing failures']);
    assert.equal(partial.pageFailures.length,5);
    assert.equal(partial.anchors.length,28);
    assert.equal(partial.pageFailures.at(-1).notice,rows[32].pageFailure.notice);
    assert.throws(() => score(rows.slice(0,33)), /15 complete pairs/);
    assert.equal(score(rows,mode === 'dry' ? null : score(series('dry'))).verdict,'held');
  }
});

test('2177 enforce all 90 rows, calibration spread, complete pairs and opening evidence on failures', () => {
  const rows = series('dry');
  composerFailure(rows[0]);
  composerFailure(rows[2]);
  for (const row of rows.slice(0,16).filter(r => r.arm === 'B')) row.probe.shown += 30;
  assert.equal(score(rows).topics.harbor.openingSpreadMs,30);
  assert.equal(score(rows).verdict,'calibration');
  for (const row of rows.slice(0,16).filter(r => r.arm === 'B')) row.probe.shown++;
  assert.equal(score(rows).verdict,'held');
  composerFailure(rows[4]);
  assert.equal(score(rows).topics.harbor.stats.ready.held,true);
  assert.throws(() => score(rows.slice(1)));
  const checks = series('compare');
  for (const row of checks.slice(0,2)) {
    composerFailure(row);
    assert.equal(metrics(row).opening,300);
    assert.throws(() => metrics(row,false));
    for (const mutation of [
      r => r.error = 'Timeout waiting for folded row frame', r => r.pageFailure.waitMs = 10999,
      r => r.pageFailure.kind = 'other', r => r.pageFailure.notice = 'x'.repeat(301),
      r => r.probe.ready = 500, r => r.probe.keys.push({}), r => r.probe.fault = 'script',
      r => r.probe.record.outcome = 'refused', r => r.probe.record.hidden_ms = 1,
      r => r.probe.hidden = true, r => delete r.probe.hidden, r => r.probe.committed = false, r => r.probe.shown = null,
      r => r.probe.answer = null, r => r.probe.press = null, r => r.probe.record.reads = [],
      r => r.preflight.busyPercent = 15, r => r.finalResources = [],
    ]) {
      const bad = structuredClone(row);
      mutation(bad);
      assert.throws(() => metrics(bad), String(mutation));
    }
  }
  checks[1].probe.record.reads[0].end_ms -= 2;
  assert.equal(score(checks,score(series('dry'))).verdict,'held');
});

function typingFailure(row, reason = 'hidden', key = 1) {
  const before = {x:40,y:100,width:300,height:40,connected:true,visibility:'visible',focused:true};
  row.probe.typingFailure = {kind:'typing', reason, key, before, after:{...before,y:900}};
}

test('2177 four fifths of scored pairs rounded up, still above the noise floor', () => {
  for (const [length, needed] of [[15,12],[14,12],[13,11]]) {
    const diffs = n => Array.from({length}, (_, i) => i < n ? 4 : 0);
    assert.equal(compare(diffs(needed - 1), 3).slower, false);
    assert.equal(compare(diffs(needed), 3).slower, true);
    assert.equal(compare(diffs(needed), 4).slower, false);
  }
});

test('2177 disclose typing incidents, retain non-typing measures and fail only the affected candidate', () => {
  const reference = series('dry');
  typingFailure(reference[1]); // B on a dry run is still today.
  const dry = score(reference);
  assert.equal(dry.verdict,'calibration');
  assert.equal(dry.topics.harbor.stats.openTyping.pairs,14);
  const rows = series('compare');
  typingFailure(rows[0]);
  typingFailure(rows[3], 'lost', 38);
  const report = score(rows,dry);
  assert.equal(report.verdict,'pass');
  assert.deepEqual(report.pageFailureCounts,{A:2,B:0});
  assert.deepEqual(report.pageFailures.map(f => [f.key, f.reason, f.before.y, f.after.y]),
    [[1,'hidden',100,900],[38,'lost',100,900]]);
  const harbor = report.topics.harbor;
  assert.equal(harbor.onTime,15);
  assert.equal(report.anchors.length,90);
  for (const line of ['foldedTyping','openTyping','liveTyping']) assert.equal(harbor.stats[line].pairs,13);
  for (const line of ['liveReading','open','refold','longFrames']) assert.equal(harbor.stats[line].pairs,15);
  typingFailure(rows[31]);
  rows[31].probe.folds[1].shift = 2;
  const failed = score(rows,dry);
  assert.equal(failed.verdict,'fail');
  assert(failed.failures.includes('orchard typing'));
  assert(failed.failures.includes('orchard reading shift'));
  assert.equal(failed.anchors[31].peaks.refold,2);
  assert.equal(failed.pageFailures.at(-1).side,'clew');
});

test('2177 combine typing and composer failures per topic including both arms of a pair', () => {
  const rows = series('compare');
  typingFailure(rows[0]);
  composerFailure(rows[1]);
  typingFailure(rows[2]);
  assert.equal(composerStop(rows.slice(0,2)),null);
  const report = composerStop(rows.slice(0,3));
  assert.equal(report.verdict,'held');
  assert.equal(report.cases,3);
  assert.equal(report.anchors.length,2);
  assert.deepEqual(report.pageFailureCounts,{A:1,B:2});
  assert.equal(report.pageFailures.at(-1).key,1);
  assert(report.failures.includes('harbor typing'));
  typingFailure(rows[5]);
  const held = score(rows,score(series('dry')));
  assert.equal(held.verdict,'held');
  assert.deepEqual(held.topics.harbor.stats.foldedTyping,{pairs:12,held:true});
  assert.equal(held.topics.harbor.stats.open.pairs,14);
});

test('2177 a typing incident never excuses a missing receipt, invalid geometry, script error or untracked key', () => {
  const row = series('compare')[0];
  typingFailure(row);
  assert.throws(() => metrics(row,false));
  for (const change of [
    r => r.probe.fault = 'script failure', r => r.probe.committed = false,
    r => delete r.probe.typingFailure.after.width, r => r.probe.typingFailure.key = 84,
    r => r.probe.typingFailure.after.y = 100, r => r.probe.typingFailure.reason = 'unknown',
    r => r.probe.keys.pop(), r => r.probe.updates.pop(), r => composerFailure(r),
  ]) {
    const bad = structuredClone(row);
    change(bad);
    assert.throws(() => metrics(bad));
  }
});

test('2177 a missing first input has no readiness or fake paint, a later fault keeps readiness', () => {
  const rows = series('compare');
  const p = rows[0].probe;
  typingFailure(rows[0], 'missing');
  p.keys[0] = {start:500, missing:true, end:505};
  delete p.ready;
  typingFailure(rows[3], 'lost', 8);
  const stats = score(rows,score(series('dry'))).topics.harbor.stats;
  assert.equal(stats.ready.pairs,14);
  assert.equal(stats.foldedTyping.pairs,13);
  assert.equal(stats.liveReading.pairs,15);
  p.keys[0].ms = 0;
  assert.throws(() => metrics(rows[0]));
  delete p.keys[0].ms;
  delete p.typingFailure;
  assert.throws(() => metrics(rows[0]));
});
