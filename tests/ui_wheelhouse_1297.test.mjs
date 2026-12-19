import test from 'node:test';
import assert from 'node:assert/strict';
import { activityPlot } from '../web/wheelhouse-activity.mjs';
import { readWheelhouse, workers } from '../web/wheelhouse.mjs';

const hour = 3_600_000, start = 10 * hour, end = start + 24 * hour;
const day = { start_ms: start, end_ms: end, dossier_births_ms: [start, end],
  buckets: [2, 4, ...Array(22).fill(0)], capped: true };

test('Wheelhouse plots elapsed hours, actual event instants and lower bounds on capped days', () => {
  const plot = activityPlot(day, [start - 1, start, start + hour, end, end + 1].map(since_ms => ({ since_ms })),
    [start - 1, start + 2 * hour, end + 1], end - hour);
  assert.equal(plot.messages, '6+');
  assert.equal(plot.births, '2+');
  assert.deepEqual(plot.ticks, [0, 480]);
  assert.deepEqual(plot.questions, [[0, 47], [20, 30.5], [480, 80]]);
  assert.deepEqual(plot.releases, [40]);
  assert.equal(plot.shade, 460);
  assert.deepEqual(plot.hours, [start, start + 6 * hour, start + 12 * hour, start + 18 * hour]);
});

test('a quiet day has a flat baseline, an unknown visit has no shade and an old visit shades the full day', () => {
  const flat = { ...day, buckets: Array(24).fill(0), dossier_births_ms: [], capped: false };
  const plot = activityPlot(flat, [], [], 0);
  assert.equal(plot.messages, '0');
  assert.equal(plot.last, 80);
  assert.doesNotMatch(plot.line, /NaN|Infinity/);
  assert.equal(plot.shade, 480);
  assert.equal(activityPlot(flat, [], [], start - 1).shade, 0);
  assert.throws(() => activityPlot({ ...flat, buckets: [] }, [], []));
});

test('At work requires recent observed work by an active participant, not a pending wait alone', () => {
  const agent = { actor_id: 'a', active: 1, enabled: true };
  const work = { by: 'a', observed: true, seen_ms: end - hour, waits: true };
  const members = [agent, { ...agent, actor_id: 'b' }];
  assert.deepEqual(workers({ work }, members, end), [agent]);
  assert.deepEqual(workers({ work }, members, end + 1), []);
  assert.deepEqual(workers({ work }, [{ ...agent, enabled: false }], end), []);
  assert.deepEqual(workers({ work: { ...work, observed: false } }, members, end), []);
});

const options = { topicId: 'trail', viewer: 'reader', current: () => true };
const answer = { topic_id: 'trail', pulse: { revision: 1 }, asks: [
  { actor_id: 'reader', message_id: 'mine' }, { actor_id: 'other', message_id: 'theirs' },
  { actor_id: 'reader', message_id: 'hidden', withheld: true }] };

test('no summary, wrong topic and superseded reads do not fan out into message or release reads', async () => {
  for (const [data, current, expected] of [[{ ...answer, pulse: null }, true, { pulse: null }],
    [{ ...answer, topic_id: 'elsewhere' }, true, null], [answer, false, null]]) {
    const result = await readWheelhouse({ ...options, current: () => current, read: async (name, args) => {
      assert.deepEqual([name, args], ['topic_pulse', { topic_id: 'trail' }]);
      return data;
    } });
    assert.deepEqual(result, expected);
  }
});

test('only the reader’s visible asks get named reads, and foreign or removed messages grant no controls', async () => {
  for (const change of [{}, { topic_id: 'elsewhere' }, { removal: {} }, { withheld: true }, { id: 'theirs' }]) {
    const result = await readWheelhouse({ ...options, read: async (name, args) => {
      if (name === 'topic_pulse') return answer;
      if (name === 'releases') return { items: [{ deployed_ms: end }] };
      assert.deepEqual([name, args], ['topic_messages', { topic_id: 'trail', message_ids: ['mine'] }]);
      return { items: [{ id: 'mine', topic_id: 'trail', intent: 'ask', ...change }] };
    } });
    assert.deepEqual(result.asks.map(ask => ask.message_id), ['mine', 'hidden']);
    assert.deepEqual([...result.messages.keys()], Object.keys(change).length ? [] : ['mine']);
    assert.deepEqual(result.deployments, [end]);
  }
});

test('leaving during a named read stops further work, including the deployment read', async () => {
  let current = true;
  const result = await readWheelhouse({ ...options, current: () => current, read: async name => {
    if (name === 'topic_pulse') return answer;
    assert.equal(name, 'topic_messages');
    current = false;
    return { items: [] };
  } });
  assert.equal(result, null);
});
