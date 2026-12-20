import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { readTopicSummary, TopicWheelhouse } from '../web/wheelhouse.mjs';
import { movingDossiers, movingList } from '../web/wheelhouse-map.mjs';
import { NOTICE_DOCK_ROOT } from '../web/open-dossiers.mjs';

test('before and after the first headline, the topic reads only current questions for this viewer', async () => {
  const asks = ['mine', 'done', 'removed', 'private', 'checking', 'other'].map(message_id => ({
    message_id, actor_id: message_id === 'other' ? 'someone' : 'reader',
    checking: message_id === 'checking', withheld: message_id === 'private',
  }));
  for (const pulse of [null, { headline: 'A quiet morning.' }]) {
    const calls = [];
    const result = await readTopicSummary({ topicId: 'trail', viewer: 'reader', current: () => true,
      read: async (view, args) => {
        calls.push(view);
        if (view === 'topic_pulse') return { topic_id: 'trail', pulse, asks };
        assert.deepEqual(args, { topic_id: 'trail', message_ids: ['mine', 'done', 'removed'] });
        return { items: args.message_ids.map(id => ({ id, topic_id: 'trail', intent: 'ask', removal: id === 'removed',
          question: { state: id === 'done' ? 'answered' : 'waiting', waiting_on: ['reader'] } })) };
      } });
    assert.deepEqual(result.asks.map(ask => ask.message_id), ['mine', 'private']);
    assert.deepEqual(calls, ['topic_pulse', 'topic_messages']);
  }
});

const working = Array.from({ length: 8 }, (_, i) => ({
  root_id: 'm' + i, title: 'Trail ' + i, unread: i % 2, stage: 'Working',
}));
const rows = [...working, { root_id: 'a', stage: 'Waiting' }, { root_id: 'b', stage: 'Open' },
  { root_id: 'c', stage: 'Working', kept: true }, { root_id: NOTICE_DOCK_ROOT, stage: 'Working' }];

test('Moving groups unread titles before Working titles and counts other open dossiers separately', () => {
  assert.deepEqual(movingDossiers(rows), {
    moving: [...working].sort((a, b) => b.unread - a.unread).map(row => ({ id: row.root_id, title: row.title, unread: Boolean(row.unread) })), more: 2,
  });
  const arrivals = movingDossiers([...rows, { root_id: 'd', title: 'Open news', stage: 'Open', unread: 2 },
    { root_id: 'e', title: 'Waiting news', stage: 'Waiting', unread: 1 }]);
  assert.deepEqual(arrivals.moving.map(row => row.id), ['m1', 'm3', 'm5', 'm7', 'd', 'e', 'm0', 'm2', 'm4', 'm6']);
  assert.equal(arrivals.more, 2);
  assert.deepEqual(movingDossiers([]), { moving: [], more: 0 });
});

test('Show all survives refills, keeps the Dock opener and moves focus to the seventh title', () => {
  const doc = miniDocument(), section = doc.byId('moving'), visit = {};
  section.ownerDocument = doc;
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  let opened;
  const paint = movingList(section, { node, link: (id, text, style) => node('a', style, text), visit,
    current: () => true, openDock: anchor => { opened = anchor; } });
  paint(rows);
  const more = section.querySelector('.wh-more');
  assert.equal(more.text, '2 more in Dossiers ›');
  assert.equal(section.querySelectorAll('a').length, 6);
  assert.equal(section.querySelectorAll('[data-unread]').length, 4);
  section.querySelector('.wh-show-all').onclick();
  assert.equal(doc.activeElement.text, 'Trail 4');
  assert.equal(section.querySelectorAll('a').length, 8);
  paint(rows.slice(1));
  assert.equal(section.querySelectorAll('a').length, 7);
  assert.equal(section.querySelector('.wh-show-all'), null);
  section.querySelector('.wh-more').onclick();
  assert.equal(opened, more);
  paint(working);
  assert.equal(section.querySelector('.wh-more'), null);
  paint([]);
  assert.equal(section.childElementCount, 0);
});

test('Feed coalesces Dock changes, drops stale pages and never repaints a retired visit', async () => {
  const reads = [], painted = [];
  const wheelhouse = new TopicWheelhouse({ topicId: 'a', bootstrap: { authority: {} }, current: feed => feed,
    hold: paint => paint(), feedRows: () => new Promise(resolve => reads.push(resolve)) });
  wheelhouse.visit = { feed: true, host: { isConnected: true } };
  wheelhouse.updateMap = list => painted.push(list);
  let scheduled = 0;
  wheelhouse.feedRowsChanged = () => scheduled++;
  const pending = wheelhouse.refillFeedRows();
  await wheelhouse.refillFeedRows();
  await wheelhouse.refillFeedRows();
  assert.equal(reads.length, 1);
  reads[0](['stale']);
  await pending;
  assert.deepEqual(painted, []);
  assert.equal(scheduled, 1);
  const refill = wheelhouse.refillFeedRows();
  reads[1](['new']);
  await refill;
  assert.deepEqual(painted, [['new']]);
  const leaving = wheelhouse.refillFeedRows();
  wheelhouse.clear();
  reads[2](['old topic']);
  await leaving;
  assert.deepEqual(painted, [['new']]);
});
