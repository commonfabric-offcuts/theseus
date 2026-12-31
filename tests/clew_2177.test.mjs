import test from 'node:test';
import assert from 'node:assert/strict';
import {weight} from '../tools/clew_probe.mjs';
import {order, compare, score, counts, metrics, topics} from '../tools/clew_score.mjs';

const assets = side => [
  {path:side === 'today' ? '/b/xyz/startup-app.mjs' : '/b/xyz/clew.mjs', bytes:81, end:12},
  {path:'/b/xyz/page.css', bytes:12, end:4},
];
const series = (mode, engine = 'safari') => topics.flatMap(topic =>
  Array.from({length:15}, (_, i) => i + 1).flatMap(pair => order(pair).map(arm => {
    const side = mode === 'compare' && arm === 'B' ? 'clew' : 'today';
    const resources = assets(side);
    const update = {settled:true, shift:0, ms:40, answer:6500};
    return {mode, pair, arm, side, engine, topic, version:'26', checkout:'abc', harness:'def',
      build:'stamp', shape:'random', topics:counts, before:1, after:1, resources, weight:weight(resources, side),
      probe:{
        press:0, answer:20, shown:320, ready:500 + (arm === 'B' ? 3 : 0), maxCards:300, returned:10,
        hidden:false, committed:true, viewport:[1280,800,1],
        record:{topic_id:topic, build:'stamp', kind:'topic_open', opening:'switch', visible_at_start:true,
          hidden_ms:0, first_card_ms:20, cards_shown_ms:25, reads:[{view:'topic_opening', end_ms:10}],
          browser:engine === 'safari' ? 'webkit' : 'chromium'},
        scrollResult:{duration:5000, moved:1000, frames:[33,34,16]},
        keys:Array.from({length:83}, (_, j) => ({ms:20, start:500 + j*90})),
        folds:[{...update,open:true},{...update,open:false}],
        updates:[{...update,typing:true},{...update,typing:false}],
      }};
  })));

test('2177 reject the wrong bundle on either page and missing or unmeasured styles', () => {
  assert.throws(() => weight(assets('today'), 'clew'), /startup-app/);
  assert.throws(() => weight(assets('clew'), 'today'), /startup-app/);
  assert.throws(() => weight(assets('today').slice(0,1), 'today'), /sizes/);
  assert.throws(() => weight([...assets('today'),{path:'/extra.css',bytes:0}], 'today'), /sizes/);
  assert.deepEqual(weight(assets('today'), 'today').styles, {requests:1,bytes:12});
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
    r => r.after = 2.5, r => r.before = 2.5, r => r.probe.hidden = true, r => r.probe.returned = 301,
    r => delete r.probe.record.visible_at_start, r => r.probe.record.hidden_ms = 1, r => r.probe.keys.pop(),
    r => r.probe.record.reads = [], r => r.probe.committed = false, r => r.probe.fault = 'input lost',
    r => r.probe.updates[0].answer = 50000, r => r.probe.folds[0].settled = false,
    r => r.probe.record.cards_shown_ms = null, r => r.probe.record.build = 'mismatch',
    r => r.shape = 'other', r => r.harness = 'other', r => r.probe.viewport = [320,700,2],
  ]) {
    const bad = structuredClone(cases[2]);
    change(bad);
    assert.throws(() => score([...cases.slice(0,2), bad, ...cases.slice(3)]), String(change));
  }
});
