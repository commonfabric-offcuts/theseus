import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicViews } from '../web/topic-views.mjs';

const current = () => true;
const row = (id, revision = 1) => ({
  message_id: id, seq: Number(id.slice(1)), acts: { star_revision: revision, starred: revision % 2 === 1 },
});
const answer = (ids, version = 7) => ({
  instance_id: 'i', topic_id: 't', version, items: ids.map(id => row(id)),
});
function scattered(n, options = {}) {
  const views = new TopicViews({ instanceId: 'i', topicId: 't', window: () => ({}), ...options });
  for (let seq = 2; seq <= n * 2; seq += 2) views.messages.set('m' + seq, { id: 'm' + seq, seq, acts: {} });
  return views;
}

test('1747 a star refresh across 40 separated messages costs one read, twice, with no empty-window read', async () => {
  const empty = scattered(0);
  assert.equal(await empty.readActs(1, assert.fail, current), true);
  const views = scattered(40), ids = [...views.messages.keys()];
  for (const revision of [1, 2]) {
    const calls = [];
    await views.readActs(revision, async (name, args) => {
      calls.push([name, args]);
      return { ...answer([], revision), items: ids.map(id => row(id, revision)) };
    }, current);
    assert.deepEqual(calls, [['message_acts', { topic_id: 't', message_ids: ids }]]);
    for (const item of views.messages.values()) assert.deepEqual(item.acts, row(item.id, revision).acts);
  }
});

test('1747 chunks admit supplemental and Reader originals once, preserve newer revisions and request neighbours once', async () => {
  const asked = [], batches = [];
  const views = scattered(199, { invalidate: (...args) => asked.push(args) });
  const extra = { id: 'm401', seq: 401 }, held = views.messages.get('m2');
  views.actMessages = () => new Map([...views.messages, [extra.id, extra]]);
  views.showAlone('m403', 403);
  await views.readActs(7, async (name, args) => {
    batches.push(args.message_ids);
    held.acts = row('m2', 2).acts;
    return answer(args.message_ids, 6 + batches.length);
  }, current);
  assert.deepEqual(batches.map(ids => ids.length), [100, 100, 1]);
  assert.deepEqual(batches.flat(), [...views.messages.keys(), 'm401', 'm403']);
  assert.equal(extra.acts.starred, true);
  assert.equal(views.alone.acts.starred, true);
  assert.equal(held.acts.starred, false);
  assert.equal(views.neighborsAt, 7);
  assert.deepEqual(asked, [['neighbors', 7, true]]);
  views.showAlone(extra.id, extra.seq);
  const ids = [];
  await views.readActs(7, async (_, args) => { ids.push(...args.message_ids); return answer(args.message_ids); }, current);
  assert.deepEqual(ids, [...views.messages.keys(), extra.id]);
});

test('1747 stale, superseded or invalid batches never partially apply or start paging', async () => {
  for (const problem of ['behind', 'superseded', 'instance', 'topic', 'foreign', 'duplicate', 'malformed', 'busy']) {
    const views = scattered(101);
    let count = 0, active = true;
    const refresh = views.readActs(7, async (_, { message_ids }) => {
      assert.ok(message_ids);
      const response = answer(message_ids);
      if (++count === 1) return response;
      if (problem === 'behind') response.version = 6;
      if (problem === 'superseded') active = false;
      if (problem === 'instance') response.instance_id = 'elsewhere';
      if (problem === 'topic') response.topic_id = 'elsewhere';
      if (problem === 'foreign') response.items.push(row('m2'));
      if (problem === 'duplicate') response.items.push(response.items[0]);
      if (problem === 'malformed') response.items[0].acts = [];
      if (problem === 'busy') return { error: { code: 'DATABASE_BUSY' } };
      return response;
    }, () => active);
    if (problem === 'superseded') assert.equal(await refresh, false);
    else if (problem === 'busy') await assert.rejects(refresh, /DATABASE_BUSY/);
    else await assert.rejects(refresh, { code: problem === 'behind' ? 'RESOURCE_NOT_CURRENT' : 'INVALID_FRESHNESS_VIEW' });
    assert.equal(count, 2);
    assert.deepEqual(views.messages.get('m2').acts, {});
    assert.equal(views.neighborsAt, undefined);
  }
});

test('1747 an older server refusing IDs mid-refresh restarts with the original paged read', async () => {
  const views = scattered(101, { window: null }), calls = [];
  await views.readActs(7, async (_, args) => {
    calls.push(args);
    if (calls.length === 1) return answer(args.message_ids, 8);
    if (args.message_ids) throw Object.assign(Error(), { details: { error: { code: 'INVALID_ARGUMENT' } } });
    return { ...answer(['m202']), next_cursor: null };
  }, current);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], { topic_id: 't', limit: 100 });
  assert.deepEqual(views.messages.get('m2').acts, {});
  assert.equal(views.messages.get('m202').acts.starred, true);
  assert.equal(views.neighborsAt, 7);
});

test('1747 a byte-limited batch splits only its own IDs and stops on an oversized singleton', async () => {
  const views = scattered(3), batches = [];
  const large = { error: { code: 'VIEW_TOO_LARGE' } };
  await views.readActs(7, async (_, { message_ids }) => {
    batches.push(message_ids);
    return message_ids.length > 2 ? large : answer(message_ids);
  }, current);
  assert.deepEqual(batches, [['m2', 'm4', 'm6'], ['m2'], ['m4', 'm6']]);
  for (const item of views.messages.values()) assert.equal(item.acts.starred, true);
  await assert.rejects(scattered(1).readActs(7, async () => large, current), /VIEW_TOO_LARGE/);
});
