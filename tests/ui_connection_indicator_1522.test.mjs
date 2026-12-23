import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { ReleaseToasts } from '../web/release-toasts.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { Api, AttemptError, answered } from '../web/api.mjs';
import { connectionRow, showLine } from '../web/lines.mjs';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { ReadNotices } from '../web/read-notices.mjs';

function setup() {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  doc.documentElement = doc.byId('html');
  let now = 0, task, tries = 0;
  const timers = {
    setTimeout(run, delay) { return task = { run, due: now + delay }; },
    clearTimeout(id) { if (task === id) task = null; },
  };
  const owner = new ReleaseToasts({ doc, instanceId: 'fixture', now: () => now, timers, retry: () => ++tries });
  const at = time => {
    now = time;
    if (task && task.due <= now) task.run();
    return owner.panel.view;
  };
  return { doc, owner, at, tries: () => tries };
}

test('1522 a late hold needs its own continuous minute, retaining the feed start', async () => {
  const { doc, owner, at, tries } = setup();
  owner.start(false);
  assert.equal(at(2999).tone, 'good');
  assert.equal(at(3000).title, 'Reconnecting to Theseus');
  assert.equal(at(20000).title, 'Still reconnecting');
  at(59000); owner.start(false, true);
  const ready = owner.gap.ready;
  assert.equal(at(60000).tone, 'warn');
  owner.start(true, true);
  assert.equal(at(118999).tone, 'warn');
  assert.equal(at(119000).tone, 'red');
  assert.equal(owner.panel.view.began, 0);
  assert.equal(doc.body.querySelector('.connection-toast'), null);
  owner.panel.open(); assert.equal(tries(), 0);
  owner.panel.tryNow.onclick(); assert.equal(tries(), 1);
  assert.equal(owner.panel.view.tone, 'red');
  owner.recovered(); assert.equal(await ready, true);
  assert.equal(owner.panel.view.tone, 'good');
  assert.deepEqual(owner.panel.view.last, { start: 0, end: 119000 });
  assert.match(owner.panel.detail.textContent, /^Last interruption /);
  owner.panel.close();
});

test('1522 release alone and stop alone are not updating, a feed gap alone never turns red', () => {
  const { owner, at } = setup();
  const observation = { instance_id: 'fixture', commit_seq: 10,
    release: { number: 9, phase: 'starting', started_ms: 10, commit: 'a'.repeat(40) } };
  owner.start(false);
  owner.observe(observation);
  assert.equal(at(3000).title, 'Reconnecting to Theseus');
  assert.equal(at(70000).tone, 'warn');
  assert.equal(owner.panel.dot.title, 'Connection: reconnecting · 1:10');
  assert.equal(owner.gap.proven, false);
  owner.start(true, true);
  assert.equal(at(70000).title, 'Still updating');
  at(129999); owner.recovered();
  assert.equal(at(130000).tone, 'good');
  const fresh = setup();
  fresh.owner.start(true, true);
  assert.equal(fresh.at(3000).title, 'Reconnecting to Theseus');
  fresh.owner.observe(observation);
  assert.equal(fresh.at(3000).title, 'Theseus is updating');
});

test('1522 read and update retries remain independent, newest first, with a separate build offer', async () => {
  const { doc, owner, at } = setup();
  const host = doc.byId('page-notices'), reads = new ReadNotices(host, () => true);
  let retries = 0, updates = 0, reloads = 0;
  host.ownerDocument = doc;
  reads.connect(owner);
  owner.updates('Still catching up', () => ++updates);
  at(5000);
  const row = reads.offer('a', 'topic', () => ++retries, () => {}, { immediate: true });
  owner.offerReload(() => ++reloads);
  assert.equal(host.children.length, 0);
  const panel = owner.panel;
  panel.open();
  assert.equal(retries + updates + reloads, 0);
  assert.equal(panel.list.children.length, 3);
  assert.equal(panel.list.children[0].children[1], row.button);
  assert.equal(panel.list.children[1].children[1].textContent, 'Retry updates');
  owner.updateAction.onclick(); await row.button.onclick();
  assert.deepEqual([retries, updates, reloads], [1, 1, 0]);
  row.button.focus(); reads.clear('a');
  assert.equal(doc.activeElement, panel.dismiss);
  assert.equal(panel.view.tone, 'warn');
  owner.updates('');
  assert.equal(panel.view.tone, 'good');
  assert.equal(panel.dot.getAttribute('aria-label'), 'Connection: all good · Theseus updated');
  assert.equal(panel.list.children.length, 1);
  panel.close(); panel.open();
  assert.equal(panel.list.children[0], owner.info);
  owner.dispose();
});

test('1522 a read during a brief outage cannot break the quiet interval', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { doc, owner, at } = setup();
  const host = doc.byId('page-notices');
  host.ownerDocument = doc;
  const reads = new ReadNotices(host, () => true, () => Boolean(owner.gap));
  const row = reads.offer('a', 'topic', () => {}, () => {});
  owner.start(false, true);
  at(100);
  reads.connect(owner);
  row.failed();
  owner.updates('Updates delayed', () => {});
  assert.equal(at(2000).tone, 'good');
  owner.updates('');
  t.mock.timers.tick(2250);
  row.failed();
  assert.equal(owner.panel.view.rows.length, 0);
  assert.equal(host.children.length, 0);
  owner.recovered();
  t.mock.timers.tick(1750);
  assert.equal(at(4000).last, undefined);
  assert.equal(owner.panel.view.rows.length, 0, 'time alone must not reveal a stale failure');
  row.failed();
  assert.equal(owner.panel.view.rows.length, 1, 'a fresh failure can offer a retry');
  reads.clear('a');
  assert.equal(owner.panel.view.tone, 'good');
});

test('1522 two feed cursors share one visible action without losing either owner', async () => {
  const { doc, owner } = setup();
  const host = doc.byId('page-notices');
  host.ownerDocument = doc;
  const reads = new ReadNotices(host, () => true);
  reads.connect(owner);
  const tries = [];
  reads.offer('all', 'topic_messages', () => tries.push('all'), () => {}, { immediate: true });
  reads.offer('reader', 'topic_messages', () => tries.push('reader'), () => {}, { immediate: true });
  owner.panel.open();
  assert.equal(owner.panel.list.children.length, 1);
  const retry = owner.panel.list.children[0].querySelector('button');
  await retry.onclick();
  assert.deepEqual(tries, ['all', 'reader']);
  reads.clear('all');
  await retry.onclick();
  assert.deepEqual(tries, ['all', 'reader', 'reader']);
  reads.clear('reader');
  assert.equal(owner.panel.view.tone, 'good');
  owner.dispose();
});

test('1522 only transport-only lines move, while save controls and access failures stay local', async () => {
  const { doc, owner } = setup(), line = doc.byId('app-status'), retry = doc.createElement('button');
  const api = new Api('fixture', () => { throw new TypeError('Offline'); });
  let lost;
  try { await api.view('topic', {}); } catch (error) { lost = error; }
  assert.ok(lost instanceof AttemptError);
  connectionRow(line, text => owner.warning(line, text, retry));
  showLine(line, lost);
  assert.equal(line.hidden, true);
  assert.equal(owner.panel.view.rows.length, 1);
  answered();
  assert.equal(owner.panel.view.rows.length, 0);
  showLine(line, ['Couldn’t confirm save', lost, retry]);
  assert.equal(line.hidden, false);
  assert.equal(line.querySelector('button'), retry);
  assert.equal(owner.panel.view.rows.length, 0);
  showLine(line, new AttemptError('Access refused.', 403, { error: { code: 'FORBIDDEN' } }));
  assert.equal(line.hidden, false);
  assert.equal(line.textContent, 'Access refused.');
  assert.equal(owner.panel.view.rows.length, 0);
  connectionRow(line, null);
});

test('1522 startup keeps its notice, later page waits share the panel and retry the build check', async () => {
  const { doc, owner, at } = setup();
  const status = doc.byId('topic-reconnecting');
  doc.getElementById = id => doc.byId(id);
  let reads = 0;
  const shell = new Shell({ doc, win: null, build: 'old', pause: (_, signal) => new Promise(resolve => signal.addEventListener('abort', resolve)),
    served: async () => ++reads === 1 ? undefined : 'new' });
  shell.reconnecting(true);
  assert.equal(status.hidden, false);
  shell.page = { connectionNotice(text) {
    owner.transport('opening', text, () => shell.retryBuild());
    return true;
  } };
  const result = shell.waitForBuild(() => shell.reconnectingTo({ title: 'Trails', go: { id: 't1' } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(status.hidden, true);
  assert.equal(at(2999).tone, 'good');
  const [row] = at(3000).rows;
  assert.match(row.children[0].textContent, /Trails opens/);
  owner.panel.open();
  assert.equal(reads, 1);
  row.querySelector('button').onclick();
  assert.equal(await result, 'new');
  assert.equal(reads, 2);
  assert.equal(owner.panel.view.tone, 'good');
  owner.dispose();
});

test('1522 a Reader removed in the close turn returns its button without a focus or close event', () => {
  const { doc, owner } = setup();
  const brand = doc.createElement('div'), reader = doc.createElement('dialog'), title = doc.createElement('div');
  doc.body.append(brand, reader);
  title.className = 'reader-title-row';
  reader.append(title);
  let removal;
  doc.defaultView = { MutationObserver: class {
    constructor(callback) { this.callback = callback; }
    observe() { removal = this.callback; }
    disconnect() { removal = null; }
  } };
  doc.querySelector = selector => selector === '.connection-brand' ? brand :
    selector === '#reader:modal' && reader.open ? reader : null;
  reader.open = true;
  reader.close = () => { reader.open = false; };
  const { panel } = owner;
  panel.place();
  assert.equal(title.children[0], panel.dot);
  reader.close();
  reader.remove();
  assert.equal(panel.dot.isConnected, false);
  removal();
  assert.equal(brand.children[0], panel.dot);
  assert.equal(removal, null);
  owner.dispose();
});

function starredFixture() {
  const { doc, owner, at } = setup();
  const host = doc.byId('page-notices');
  host.ownerDocument = doc;
  const readNotices = new ReadNotices(host, () => true);
  const outline = { doc, handles: { api: { readNotices } } };
  const stars = Object.assign(Object.create(OutlineDossiers.prototype), { outline, states: new Map(), epoch: 0 });
  const calls = [];
  stars.load = (state, more, current, opts) => calls.push([state.id, more, opts?.foreground]);
  const add = id => {
    const state = { id, box: doc.createElement('div'), visible: true, links: new Map(), stars: [],
      next: 41, error: { kind: 'retry', lostContact: true } };
    stars.states.set(id, state);
    stars.paint(state);
    return state;
  };
  return { doc, owner, at, host, readNotices, stars, calls, add };
}

test('1522 a lost starred read before socket close stays quiet through a short restart', () => {
  for (const opening of [false, true]) {
    const { owner, at, host, readNotices, stars, add } = starredFixture();
    if (!opening) readNotices.connect(owner);
    const state = add('early');
    assert.equal(host.children.length, 0);
    if (opening) readNotices.connect(owner);
    assert.equal(at(0).tone, 'good');
    at(100); owner.start(false, true);
    assert.equal(at(950).tone, 'good');
    assert.equal(owner.panel.view.rows.length, 0);
    owner.recovered();
    state.error = null;
    stars.paint(state);
    assert.equal(at(3100).tone, 'good');
    assert.equal(owner.panel.view.last, undefined);
    owner.dispose();
  }
});

test('1522 lost contact groups visible first pages and leaves answered failures to the list', async () => {
  const { doc, owner, at, readNotices, stars, calls, add } = starredFixture();
  readNotices.connect(owner);
  const first = add('first'), second = add('second');
  stars.paint(first);
  assert.equal(first.box.children.length, 0);
  assert.equal(second.box.children.length, 0);
  assert.equal(at(2999).tone, 'good');
  assert.equal(at(3000).tone, 'warn');
  assert.equal(owner.panel.view.rows.length, 1);
  const button = owner.panel.view.rows[0].querySelector('button');
  assert.equal(button.textContent, 'Retry starred dossiers');
  await button.onclick();
  assert.deepEqual(calls, [['first', false, true], ['second', false, true]]);
  first.error = { kind: 'forbidden' };
  stars.paint(first);
  assert.match(first.box.text, /Starred dossiers are unavailable/);
  await button.onclick();
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1)[0], 'second');
  // Folding the outcome removes the warning. Reopening must restore the
  // connection warning until the read gets an answer.
  stars.parents = () => [];
  stars.sync();
  assert.equal(owner.panel.view.tone, 'good');
  const parent = doc.createElement('a');
  parent.dataset.topicId = second.id;
  stars.parents = () => [parent];
  stars.place = () => {};
  stars.viewport = { observe() {}, disconnect() {} };
  stars.sync();
  assert.equal(at(6000).tone, 'warn');
  const restored = owner.panel.view.rows[0].querySelector('button');
  await restored.onclick();
  assert.deepEqual(calls[3], ['second', false, true]);
  second.error = { kind: 'retry', more: false, lostContact: false };
  stars.paint(second);
  assert.equal(owner.panel.view.tone, 'good');
  add('leaving');
  stars.reset();
  assert.equal(readNotices.rows.size, 0);
  await restored.onclick();
  assert.equal(calls.length, 4);
  owner.dispose();
});
