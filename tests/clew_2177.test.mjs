import test from 'node:test';
import assert from 'node:assert/strict';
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
    return {mode, pair, arm, side, engine, topic, version:'26', checkout:'abc', harness:'def',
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
    r => r.builds.today = 'unrelated', r => r.after = 2.5, r => r.before = 2.5, r => r.probe.hidden = true, r => r.probe.returned = 301,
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
