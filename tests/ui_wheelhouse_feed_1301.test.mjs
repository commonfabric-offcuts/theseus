import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { readWheelhouse, targetMini, TopicWheelhouse } from '../web/wheelhouse.mjs';

test('the Feed strip needs only the summary and counts only waits for this reader', async () => {
  const reads = [];
  const mine = { message_id: 'mine', actor_id: 'r' }, hidden = { ...mine, withheld: true, message_id: 'hidden' };
  const pulse = { headline: 'The bridge is open.' }, activity = { capped: true };
  const refresh = { pending: true }, heartbeat = { cadence: 'hand', revision: 2 };
  const result = await readWheelhouse({ viewer: 'r', topicId: 'a', compact: true, current: () => true,
    read: async (name, args) => {
      reads.push([name, args]);
      return { topic_id: 'a', pulse, refresh, heartbeat, activity, asks: [mine, { ...mine, checking: true }, { actor_id: 'b' }, hidden], course: [{ title: 'Survey' }], tiles: [{ root_id: 'map' }] };
    } });
  assert.deepEqual(reads, [['topic_pulse', { topic_id: 'a' }]]);
  assert.deepEqual(result, { pulse, refresh, heartbeat, activity, asks: [mine, hidden] });
  const empty = await readWheelhouse({ viewer: 'r', topicId: 'a', compact: true, current: () => true,
    read: async () => ({ topic_id: 'a', pulse: null, refresh, heartbeat }) });
  assert.deepEqual(empty, { pulse: null, refresh, heartbeat });
});

test('duplicate Feed notifications share a visit and a late summary cannot paint after a mode switch', async () => {
  let finish, reads = 0, paints = 0;
  const wheelhouse = new TopicWheelhouse({ topicId: 'a', bootstrap: { instance_id: 'demo', actor: 'r',
    authority: { authority_epoch: 1 } }, authority: () => ({ authority_epoch: 1 }), current: feed => feed, context: () => { paints++; },
    read: () => { reads++; return new Promise(resolve => { finish = resolve; }); } });
  const host = { isConnected: true, childNodes: [] };
  wheelhouse.showFeed(host);
  wheelhouse.showFeed(host);
  assert.equal(reads, 1);
  wheelhouse.clear();
  finish({ topic_id: 'a', pulse: { headline: 'Late' }, asks: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(paints, 0);
  assert.equal(wheelhouse.visit, null);
});

test('expansion reads the complete map without changing the filtered or partially loaded rail', async () => {
  const rows = ['first', 'second', 'last'].map(root_id => ({ root_id }));
  const dock = Object.create(OpenDossiers.prototype);
  dock.unfiltered = { items: new Map([['first', rows[0]]]), listCount: 3, cursor: [1] };
  dock.archiveFolds = new Map();
  const reads = [];
  dock.read = async ({ cursor }) => {
    reads.push(cursor);
    return { counts: { open_dossiers: 3 }, items: cursor ? rows.slice(1) : rows.slice(0, 1), next_cursor: cursor ? null : [1] };
  };
  assert.deepEqual(await dock.wheelhouseRows(() => true), rows);
  assert.deepEqual(reads, [undefined, [1]]);
  assert.equal(dock.unfiltered.items.size, 1);
  dock.read = async () => ({ counts: { open: 3 }, items: rows.slice(0, 1), next_cursor: [1] });
  await assert.rejects(dock.wheelhouseRows(() => true), /could not be confirmed/);
  dock.unfiltered = { items: new Map(rows.map(row => [row.root_id, row])), listCount: 3, cursor: null };
  assert.deepEqual(await dock.wheelhouseRows(() => true), rows);
});

test('target minis use the Target line’s own check and measurement words', () => {
  assert.equal(targetMini({ word: 'not_on_target', counts: { total: 2, passing: 1, failing: 1 } }),
    'Not on target yet · 1 failing, 1 passing');
  assert.equal(targetMini({ word: 'on_target', counts: { total: 1, passing: 0, holding: 1 } }),
    'On target · 1 holding');
  assert.equal(targetMini({ word: null, counts: { total: 0 } }), 'No target yet');
});

test('a complete Feed rail still needs exact question counts when one dossier has multiple asks', async () => {
  const dock = Object.create(OpenDossiers.prototype);
  const row = { root_id: 'first', wait_counts: { questions: 1 } };
  dock.unfiltered = { items: new Map([['first', row]]), listCount: 1, cursor: null };
  dock.archiveFolds = new Map();
  dock.read = async args => {
    assert.equal(args.one_dossier, true);
    return { items: [{ ...row, wait_counts: { questions: 2 } }], counts: { open: 1 }, next_cursor: null };
  };
  const [item] = await dock.wheelhouseRows(() => true);
  assert.equal(item.wait_counts.questions, 2);
  assert.equal(row.wait_counts.questions, 1);
});

test('a rejected background read cannot cancel a newer request to open the whole card', async () => {
  let reject, reads = 0;
  const wheelhouse = new TopicWheelhouse({ topicId: 'a', bootstrap: { instance_id: 'demo', actor: 'r',
    authority: { authority_epoch: 1 } }, authority: () => ({ authority_epoch: 1 }), current: feed => feed,
    read: () => { reads++; return new Promise((_, fail) => { reject = fail; }); } });
  wheelhouse.showFeed({ isConnected: true, childNodes: [] });
  wheelhouse.card = { classList: { contains: () => true }, remove() {} };
  wheelhouse.visit.showAll = true;
  wheelhouse.refresh();
  reject(Error('The old read failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(wheelhouse.visit.showAll, true);
  wheelhouse.clear();
  reject(Error('Left Feed'));
});

test('a failed expansion rereads the strip after a concurrent Update now settles', async () => {
  const authority = { authority_id: 'owner', authority_epoch: 1 };
  // The summary now opens directly. A failed dossier read must still
  // retire the stale controls when Update now settles during the read.
  const reads = [], doc = miniDocument(), host = doc.byId('feed');
  host.ownerDocument = doc;
  const make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  host.childNodes = [];
  let rejectUpdate, rejectRows, attempts = 0;
  const wheelhouse = new TopicWheelhouse({
    topicId: 'a', bootstrap: { instance_id: 'demo', actor: 'r', authority },
    authority: () => authority, current: feed => feed, context: () => ({}), status() {},
    hold: paint => paint(),
    command: () => new Promise((_, reject) => { rejectUpdate = reject; }),
    read: async name => {
      reads.push(name);
      return { topic_id: 'a', pulse: null, refresh: { pending: false }, asks: [] };
    },
    feedRows: async () => {
      if (++attempts === 1) await new Promise((_, reject) => { rejectRows = reject; });
      if (attempts === 2) throw Error('List unavailable');
      return [];
    },
  });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const sending = wheelhouse.update({ setAttribute() {} }, 0, () => true, authority);
  wheelhouse.showFeed(host);
  await turn();
  rejectUpdate(Error('Offline'));
  await sending;
  rejectRows(Error('List unavailable'));
  await turn();
  assert.equal(host.text, 'Try loading the topic summary again');
  host.querySelector('button').onclick();
  await turn();
  assert.deepEqual(reads, ['topic_pulse', 'topic_pulse', 'topic_pulse']);
  assert.match(host.text, /No summary of this topic yet.*All clear/);
});
