import assert from 'node:assert/strict';
import test from 'node:test';
import { SPARK_MS, StationTools } from '../web/work-through-tools.mjs';

const turn = (id, kinds) => ({ id, by: 'build-master', kinds });
const command = by => ({ by, kind: 'command' });

test('hosted strips show proportions and external seats retain an unknown remainder', () => {
  const activity = new StationTools();
  activity.receive([command('architect'), command('architect')], [turn('one', { shell: 3, theseus: 1 })], false);
  assert.deepEqual(activity.tally('build').segments, [['shell', .75], ['theseus', .25]]);
  assert.equal(activity.tally('build').detail, '4 tool calls last turn · 3 shell · 1 theseus');
  assert.equal(activity.tally('design').detail, '2 Theseus commands · built-ins unknown');
  assert.equal(activity.tally('design').unknown, true);
  assert.equal(activity.tally('audit'), null);
  activity.resetDay();
  assert.equal(activity.tally('design').detail, '0 Theseus commands · built-ins unknown');
  assert.equal(activity.tally('build').detail, '4 tool calls last turn · 3 shell · 1 theseus');
});

test('live commands emit one spark at a time and a finished turn emits one scaled burst', () => {
  const activity = new StationTools();
  activity.receive([command('architect')], [turn('one', { shell: 1 })], false);
  assert.equal(activity.active, false, 'initial catch-up has no effects');
  activity.receive([command('architect'), command('designer')], [turn('two', { shell: 20, edit: 4 })], true);
  activity.advance(0);
  assert.deepEqual(activity.sparks.map(spark => [spark.by, spark.kinds]), [
    ['build-master', [['shell', 10], ['edit', 2]]], ['architect', [['theseus', 1]]],
  ]);
  activity.receive([], [turn('two', { shell: 20, edit: 4 })], true);
  activity.advance(119);
  assert.equal(activity.sparks.length, 2);
  activity.advance(120);
  assert.equal(activity.sparks.length, 3);
  assert.equal(activity.sparks[2].by, 'designer');
  activity.advance(SPARK_MS + 120);
  assert.equal(activity.active, false);
});
