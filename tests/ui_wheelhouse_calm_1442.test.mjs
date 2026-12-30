import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { readTopicSummary, TopicWheelhouse } from '../web/wheelhouse.mjs';
import { movingDossiers, movingList } from '../web/wheelhouse-map.mjs';
import { NOTICE_DOCK_ROOT, OpenDossiers } from '../web/open-dossiers.mjs';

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

test('Moving shows one decorative dossier folder per title as unread status changes', () => {
  const doc = miniDocument(), section = doc.byId('moving');
  section.ownerDocument = doc;
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const paint = movingList(section, { node, visit: {}, link: (id, text, style) => node('a', style, text) });
  for (const unread of [0, 3, 0]) {
    paint([{ ...working[0], unread }]);
    const row = section.querySelector('.wh-moving-row');
    assert.equal(row.text, 'Trail 0');
    assert.equal(row.getAttribute('aria-label'), unread ? 'Trail 0 · unread' : null);
    assert.equal('unread' in row.dataset, Boolean(unread));
    assert.equal(row.childElementCount, 1);
    const folder = row.querySelector('svg');
    assert.equal(folder.getAttribute('data-glyph'), 'dossier');
    assert.equal(folder.getAttribute('aria-hidden'), 'true');
    assert.equal(folder.getAttribute('width'), '14');
    assert.equal(folder.getAttribute('height'), '14');
  }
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

test('2034 the fixed Feed shows both actions and focuses the first newly exposed title', async () => {
  const doc = miniDocument(), card = doc.byId('summary'), section = doc.byId('moving');
  section.ownerDocument = doc;
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const body = node('div', 'wh-summary-body'), actions = node('div', 'wh-moving-actions');
  card.append(body, actions);
  body.append(section);
  const rows = working.slice(0, 5).concat({ root_id: 'quiet', title: 'Quiet report' });
  const links = () => section.querySelectorAll('.wh-moving-row');
  let opened;
  const draw = movingList(section, { node, link: (id, words, style) => node('a', style, words),
    visit: {}, actions, body, current: () => true, openDock: anchor => { opened = anchor; } });
  draw(rows);
  assert.equal(body.getAttribute('data-summary-expanded'), null);
  const show = actions.querySelector('.wh-show-all'), more = actions.querySelector('.wh-more');
  assert.equal(show.hidden, false);
  assert.equal(show.text, 'Show all');
  assert.equal(more.text, '1 more in Dossiers ›');
  assert.equal(show.parent, actions);
  assert.equal(more.parent, actions);
  more.onclick();
  assert.equal(opened, more);
  // Expanding keeps the same Dock count and must leave its text node alone.
  Object.defineProperty(more, 'textContent', { writable: false });
  await show.onclick();
  assert.equal(actions.querySelector('.wh-more'), more);
  assert.equal(body.getAttribute('data-summary-expanded'), '');
  assert.equal(links().length, 5);
  assert.equal(doc.activeElement, links()[0]);
});

test('2034 Show less collapses a paged phone Feed to the latest bounded rows', async () => {
  const doc = miniDocument(), card = doc.byId('summary'), section = doc.byId('moving');
  section.ownerDocument = doc;
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const body = node('div', 'wh-summary-body'), actions = node('div', 'wh-moving-actions');
  actions.getBoundingClientRect = () => ({ top: 440 });
  card.classList.add('wheelhouse');
  card.append(body, actions);
  body.append(section);
  const all = Array.from({ length: 43 }, (_, i) => ({ root_id: 'm' + i, title: 'Report ' + i, stage: 'Working' }));
  const page = { total: 43, items: all.slice(0, 40), more: 0, commit_seq: 5 };
  const draw = movingList(section, { node, visit: { rowVersion: 1 }, actions, body, current: () => true,
    link: (id, text, style) => node('a', style, text), expand: async () => all });
  const rows = () => section.querySelectorAll('.wh-moving-row');
  const action = () => actions.querySelector('.wh-show-all');
  draw(page);
  assert.equal(body.getAttribute('data-summary-expanded'), null);
  assert.equal(rows().length, 6);
  await action().onclick();
  draw(page);
  assert.equal(rows().length, 43);
  assert.equal(action().text, 'Show less');
  await action().onclick();
  assert.equal(rows().length, 6);
  assert.equal(action().text, 'Show all');
  assert.equal(body.getAttribute('data-summary-expanded'), null);
  assert.equal(doc.activeElement, action());

  await action().onclick();
  const pressed = action();
  const arrival = { root_id: 'new-arrival', title: 'New arrival', unread: true };
  draw({ ...page, items: [arrival, ...page.items.slice(0, 39)], total: 44, commit_seq: 6 });
  assert.equal(rows()[0].text, 'New arrival');
  assert.ok(pressed.isConnected && pressed === action(), 'a Dock refill keeps the Show less button mounted');
  await pressed.onclick();
  assert.equal(rows().length, 6);
  assert.equal(rows()[0].text, 'New arrival');
  assert.equal(action().text, 'Show all');
});

test('2034 a refreshed Show all owns its pagination while the old read settles', async () => {
  const doc = miniDocument(), card = doc.byId('summary');
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const actions = node('div', 'wh-moving-actions');
  const body = node('div', 'wh-summary-body');
  const visit = { rowVersion: 1 };
  const pages = [];
  const entries = Array.from({ length: 8 }, (_, i) => ({ root_id: 'm' + i, title: 'Report ' + i, stage: 'Working' }));
  const partial = { total: 8, items: entries.slice(0, 7), more: 0, commit_seq: 1 };
  const complete = { ...partial, items: entries, commit_seq: 2 };
  card.append(actions, body);
  const drawSection = rows => {
    const section = node('section', 'wh-moving');
    section.ownerDocument = doc;
    body.replaceChildren(section);
    const draw = movingList(section, { node, visit, actions, body, current: () => section.isConnected,
      link: (id, text, style) => node('a', style, text),
      expand: () => new Promise(resolve => pages.push(resolve)) });
    draw(rows);
    return draw;
  };
  drawSection(partial);
  const toggle = actions.querySelector('.wh-show-all');
  const oldRead = toggle.onclick();
  assert.equal(toggle.disabled, true);

  const draw = drawSection(complete);
  assert.equal(actions.querySelector('.wh-show-all'), toggle);
  assert.equal(toggle.disabled, false, 'a replacement list enables the reused toggle immediately');

  draw({ ...partial, commit_seq: 3 });
  const newRead = toggle.onclick();
  assert.equal(toggle.disabled, true);
  pages[0](complete);
  await oldRead;
  assert.equal(visit.showAll, undefined, 'the obsolete read cannot expand the current list');
  assert.equal(toggle.disabled, true, 'the obsolete read cannot unlock the current request');

  pages[1](complete);
  await newRead;
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.text, 'Show less');
  assert.equal(body.querySelectorAll('.wh-moving-row').length, entries.length);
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

const turn = () => new Promise(resolve => setImmediate(resolve));
const old = { root_id: 'old', title: 'Older arrival', unread: 1, stage: 'Open' };
const leading = Array.from({ length: 40 }, (_, i) => ({
  root_id: 'r' + i, title: 'Trail ' + i, unread: 0, stage: i < 6 ? 'Working' : 'Open',
}));
const priority = { items: [old, ...leading.slice(0, 6)], total: 7, more: 34 };

test('one Feed invalidation ranks row 41 first without any cursor read, even on a closed phone', async () => {
  const dock = Object.create(OpenDossiers.prototype);
  const calls = [];
  let done;
  const painted = new Promise(resolve => { done = resolve; });
  const summary = new TopicWheelhouse({ topicId: 'a', bootstrap: { authority: {} }, current: feed => feed,
    hold: paint => paint(), feedRows: current => dock.feedSummary(current) });
  Object.assign(dock, { unfiltered: { items: new Map() }, seen: () => false, archiveFolds: new Map(),
    shown() {}, feedInvalidated: () => summary.feedRowsChanged(), read: async args => {
      calls.push(args);
      return { items: leading, counts: { open: 41 }, next_cursor: [40], commit_seq: 2, moving: priority };
    } });
  summary.visit = { feed: true, host: { isConnected: true } };
  summary.updateMap = done;
  dock.invalidate();
  dock.invalidate();
  const page = await painted;
  summary.clear();
  assert.deepEqual(calls, [{ limit: 40, include_moving: true }]);
  assert.equal(dock.unfiltered.items.size, 0);
  const { moving, more } = movingDossiers(page);
  assert.deepEqual(moving.map(row => row.id), ['old', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  assert.equal(more, 34);
});

test('Feed reuses the in-flight Dock first page without spending a sixth view read', async () => {
  const dock = Object.create(OpenDossiers.prototype);
  let finish;
  const calls = [];
  Object.assign(dock, { unfiltered: { items: new Map(), dirty: true }, archiveFolds: new Map(),
    readCurrent: () => true, seen: () => true, setCount() {}, holdLoading() {}, paint() {}, shown() {},
    feedInvalidated() {}, read: args => { calls.push(args); return new Promise(resolve => { finish = resolve; }); } });
  const loading = dock.load(dock.unfiltered);
  const read = dock.feedSummary(() => true);
  finish({ items: leading, counts: { open: 41 }, next_cursor: [40], commit_seq: 2, moving: priority });
  await loading;
  assert.deepEqual(await read, { ...priority, commit_seq: 2 });
  assert.deepEqual(calls, [{ limit: 40, include_moving: true }]);
  assert.deepEqual([...dock.unfiltered.items.values()], leading);
});

test('a Feed refresh captures the old summary before moving its Dock opener to the new one', async () => {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const captures = [];
  let opened;
  const summary = new TopicWheelhouse({ topicId: 'a', bootstrap: { authority }, authority: () => authority,
    current: feed => feed, context: () => ({ readOnly: true }), openDock: anchor => { opened = anchor; },
    read: async () => ({ topic_id: 'a', pulse: null, asks: [] }), feedRows: async () => rows,
    hold: paint => {
      // The real hold measures the reading position here, before calling paint.
      captures.push(host.querySelector('.wh-more'));
      paint();
    } });
  summary.showFeed(host);
  await turn();
  const more = host.querySelector('.wh-more');
  assert.ok(more);
  more.focus();
  for (let i = 0; i < 2; i++) {
    summary.refresh();
    await turn();
    assert.equal(captures.length, i + 2);
    assert.ok(captures.at(-1) === more, 'the old summary must still include the last row at capture');
    assert.equal(host.querySelector('.wh-more'), more);
    assert.equal(doc.activeElement, more);
  }
  more.onclick();
  assert.equal(opened, more);
  summary.clear();
});

test('a newer invalidation retires the first Feed read even before its coalescing timer fires', async () => {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const pending = [];
  const summary = new TopicWheelhouse({ topicId: 'a', bootstrap: { authority }, authority: () => authority,
    current: feed => feed, hold: paint => paint(), context: () => ({ readOnly: true }),
    read: async () => ({ topic_id: 'a', pulse: null, asks: [] }),
    feedRows: current => new Promise(resolve => pending.push({ current, resolve })) });
  summary.showFeed(host);
  await turn();
  summary.feedRowsChanged();
  assert.equal(pending[0].current(), false);
  pending[0].resolve([old]);
  await turn();
  assert.equal(pending.length, 2);
  assert.equal(host.text, '');
  pending[1].resolve(leading);
  await turn();
  assert.match(host.text, /Trail 0/);
  assert.doesNotMatch(host.text, /Older arrival/);
  summary.clear();
});

test('after expanding past forty titles a bounded refill offers every remaining title and restores focus', async () => {
  const doc = miniDocument(), section = doc.byId('moving'), visit = { rowVersion: 1 };
  section.ownerDocument = doc;
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const all = Array.from({ length: 43 }, (_, i) => ({ root_id: 'm' + i, title: 'Report ' + i, stage: 'Working' }));
  const page = { total: 43, items: all.slice(0, 40), more: 0, commit_seq: 5 };
  const pending = [];
  const paint = movingList(section, { node, visit, current: () => true,
    link: (id, text, style) => node('a', style, text),
    expand: (current, full) => new Promise(resolve => pending.push({ current, full, resolve })) });
  const show = () => section.querySelector('.wh-show-all');
  paint(page);
  assert.equal(show().text, 'Show all');
  assert.equal(pending.length, 0);
  const opening = show().onclick();
  assert.equal(pending[0].full, true);
  pending[0].resolve(all);
  await opening;
  assert.equal(doc.activeElement.text, 'Report 6');
  section.querySelectorAll('.wh-moving-row')[42].focus();
  // The delayed Dock invalidation for the same commit can arrive after the click.
  paint({ ...page });
  assert.equal(section.querySelectorAll('.wh-moving-row').length, 43);
  paint({ ...page, commit_seq: 6 });
  assert.equal(section.querySelectorAll('.wh-moving-row').length, 40);
  assert.equal(show().text, '+ 3 more');
  assert.equal(doc.activeElement, show());
  assert.equal(pending.length, 1);
  const outdated = show().onclick();
  visit.rowVersion++;
  assert.equal(pending[1].current(), false);
  pending[1].resolve(all);
  await outdated;
  assert.equal(section.querySelectorAll('.wh-moving-row').length, 40);
  const latest = show().onclick();
  pending[2].resolve(all);
  await latest;
  assert.equal(section.querySelectorAll('.wh-moving-row').length, 43);
  assert.equal(doc.activeElement.text, 'Report 40');
});
