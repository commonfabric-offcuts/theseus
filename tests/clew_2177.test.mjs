import test from 'node:test';
import assert from 'node:assert/strict';
import {busyPercent, quietSettings, waitForQuiet} from '../tools/clew_quiet.mjs';
import {weight} from '../tools/clew_probe.mjs';
import {order, compare, score, counts, metrics, topics} from '../tools/clew_score.mjs';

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
    const update = {settled:true, shift:0, ms:40, answer:6500};
    return {mode, pair, arm, side, engine, topic,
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

test('2177 both conditions matter, including the strict spread boundary and ties', () => {
  const diffs = n => Array.from({length:15}, (_,i) => i < n ? 4 : 0);
  assert.equal(compare(diffs(11), 3).slower,false);
  assert.equal(compare(diffs(12), 4).slower,false);
  assert.equal(compare(diffs(12), 3).slower,true);
  assert.throws(() => compare(diffs(12).slice(1), 3));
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
  b[15].probe.updates[1].shift = 0.01;
  b[31].probe.folds[0].lostAnchor = true;
  for (const r of b.slice(30,42)) r.probe.ready++;
  const result = score(checks,dry);
  assert.equal(result.verdict, 'fail');
  assert.deepEqual(result.failures,['harbor first frame','orchard reading shift','trail ready','trail reading shift']);
  assert.equal(score(series('compare','chromium'),score(series('dry','chromium'))).verdict,'diagnostic');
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
  assert.throws(() => score(other, held), /clock disagreement/);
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
    if (row.topic === 'harbor' && row.arm === 'A') row.probe.shown += row.pair <= 7 ? 5 : 31;
  }
  const report = score(rows);
  assert.equal(report.verdict, 'calibration');
  assert.equal(report.topics.harbor.openingSpreadMs, 31);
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
