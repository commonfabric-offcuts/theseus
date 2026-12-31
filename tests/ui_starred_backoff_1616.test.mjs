import assert from 'node:assert/strict';
import test from 'node:test';
import { answered } from '../web/api.mjs';
import { checkedView } from '../web/freshness.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { OutlineDossiers, OutlineStarPages } from '../web/outline-dossiers.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const turn = () => new Promise(setImmediate);
const page = (items = [], next_cursor = null) => ({ instance_id: 'i', items, next_cursor });
const busy = { error: { code: 'RESOURCE_NOT_CURRENT' } };
const working = ids => page(ids.map(topic_id => ({
  topic_id, stars: page([{ topic_id, star: 8, dossier: { id: 'd', name: 'Diary' } }], 8),
  memory_stars: page([{ topic_id, star: 6, item_id: 'n', title: 'Notes' }]),
  image_stars: page([{ topic_id, star: 4, source_ref: { kind: 'message', id: 'm' },
    attachment_id: 'p', attachment: { id: 'p', name: 'Map.png' } }]),
})));

function fixture(t, count = 1) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const doc = miniDocument(), calls = [], announcements = [], parents = [];
  doc.visibilityState = 'visible';
  doc.defaultView = {
    MutationObserver: class { observe() {} },
    IntersectionObserver: class {
      constructor(visit) { this.visit = visit; }
      observe() {} unobserve() {} disconnect() {}
    },
  };
  const list = doc.byId('topics');
  list.className = 'ol-topics';
  for (let i = 0; i < count; i++) {
    const parent = doc.createElement('a');
    parent.dataset.topicId = 't' + i;
    parent.getClientRects = () => [{}];
    list.append(parent);
    parents.push(parent);
  }
  const bootstrap = { instance_id: 'i', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 1 },
    read_formats: { outline_star_pages: ['outline-star-pages-v1'], image_stars: ['image-stars-v1'] },
    transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
      foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
      background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
  const rail = Object.assign(Object.create(OutlineRail.prototype), {
    doc, list, host: list, handles: { bootstrap }, tree: { say: words => announcements.push(words) },
    scheduleSnapshot: () => {}, warmOutlineScopes: () => {}, resumeOutline: () => {},
    answer: () => busy,
    read(name, args, lane) {
      calls.push({ name, args, lane, at: Date.now() });
      return this.answer(args.topic_ids);
    },
  });
  rail.starPages = new OutlineStarPages(rail);
  rail.starLists = [{}, { pages: true }, { pictures: true }].map(options => {
    const group = new OutlineDossiers(rail, options);
    group.place = ({ box }) => { if (!box.isConnected) list.append(box); };
    group.sync();
    return group;
  });
  const tick = async (ms = 0) => {
    await turn();
    t.mock.timers.tick(ms);
    await turn();
    // The zero-delay batch flush is queued by the loaders' microtasks.
    t.mock.timers.tick(0);
    await turn();
  };
  const show = (isIntersecting, rows = parents) => {
    for (const group of rail.starLists) group.viewport.visit(rows.map(target => ({ target, isIntersecting })));
  };
  const rows = () => rail.starLists.flatMap(group => [...group.states.values()]);
  const notice = () => list.querySelector('.ol-star-retry');
  show(true);
  return { rail, doc, list, calls, tick, show, rows, notice, announcements, parents };
}

test('ten rejected topics across all three lists share one 2 s batch despite new contact and sidebar refresh', async t => {
  const f = fixture(t, 10);
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.rows().length, 30);
  assert.ok(f.rows().every(row => !row.box.text));
  f.rail.answer = working;
  answered(); answered();
  await f.rail.starLists[0].refresh(null, new Set(['t0']));
  await f.tick(1999);
  assert.equal(f.calls.length, 1);
  await f.tick(1);
  assert.deepEqual(f.calls.map(c => [c.name, c.lane, c.at, c.args.topic_ids.length]), [
    ['outline_star_pages', 'background', 0, 10], ['outline_star_pages', 'background', 2000, 10],
  ]);
  assert.ok(f.rows().every(row => row.loaded && !row.error && row.stars.length === 1));
  assert.equal(f.rail.starRetryTimer, null);
  assert.deepEqual(f.announcements, []);
});

test('2127 a recovered row cannot return its original failed promise to a late opening refresh', async t => {
  const f = fixture(t);
  f.rail.openingStarReads = new WeakMap();
  await f.tick();
  assert.ok(f.rows().every(row => row.error?.kind === 'retry'));
  f.rail.answer = working;
  await f.tick(2000);
  assert.ok(f.rows().every(row => row.loaded && !row.error));
  const checked = f.rail.starLists[0].refresh(new Set());
  await f.tick();
  assert.deepEqual(await checked, [true]);
});

test('three uncoded 503 responses retain the links and recover quietly on the 30 s attempt', async t => {
  const f = fixture(t);
  f.rail.answer = working;
  await f.tick();
  const links = f.rows().map(row => row.box.children[0]);
  f.rail.answer = () => { throw Object.assign(Error('Unavailable'), { status: 503 }); };
  for (const group of f.rail.starLists) group.load(group.states.get('t0'));
  for (const delay of [0, 2000, 8000]) {
    await f.tick(delay);
    assert.equal(f.notice(), null);
    f.rows().forEach((row, i) => {
      assert.equal(row.box.children[0], links[i]);
      assert.equal(row.box.childElementCount, 1);
      assert.equal(row.box.getAttribute('aria-busy'), 'false');
    });
  }
  f.rail.answer = working;
  await f.tick(30000);
  assert.deepEqual(f.calls.map(c => c.at), [0, 0, 2000, 10000, 40000]);
  assert.ok(f.rows().every(row => !row.error));
  assert.deepEqual(f.announcements, []);
});

test('one polite notice survives two failed presses and clears on a quiet minute retry', async t => {
  const f = fixture(t, 10);
  for (const delay of [0, 2000, 8000, 29999]) {
    await f.tick(delay);
    assert.equal(f.notice(), null);
  }
  await f.tick(1);
  const line = f.notice();
  assert.equal(f.list.querySelectorAll('.ol-star-retry').length, 1);
  assert.equal(f.list.children.at(-1), line);
  assert.equal(line.text, "Starred items didn't load · Retry");
  const button = line.querySelector('button');
  button.focus();
  for (const n of [5, 6]) {
    button.onclick();
    await f.tick();
    assert.equal(f.calls.length, n);
    assert.equal(f.calls.at(-1).lane, 'foreground');
    assert.equal(f.calls.at(-1).args.topic_ids.length, 10);
    assert.equal(f.notice(), line);
  }
  await f.tick(60000);
  assert.equal(f.calls.length, 7);
  assert.equal(f.notice(), line);
  assert.deepEqual(f.announcements, [line.text]);
  f.rail.answer = working;
  await f.tick(59999);
  assert.equal(f.calls.length, 7);
  await f.tick(1);
  assert.equal(f.calls.at(-1).lane, 'background');
  assert.equal(f.calls.length, 8);
  assert.equal(f.notice(), null);
  assert.equal(f.doc.activeElement, f.parents[0]);
  assert.equal(f.rail.starRetryTimer, null);
});

function throughShell(rail) {
  const shell = new Shell({ doc: null, win: null });
  const read = rail.read.bind(rail);
  shell.handles = rail.handles;
  shell.read = async (...args) => checkedView(await read(...args), 'i');
  rail.read = shell.view.bind(shell);
}

test('the shell leaves busy star batches on the shared clock and still retries other busy lists', async t => {
  const f = fixture(t);
  throughShell(f.rail);
  f.rail.answer = () => ({ error: { code: 'SERVER_BUSY' } });
  await f.tick();
  assert.ok(f.rows().every(row => row.error?.kind === 'retry' && !row.busy));
  const topics = f.rail.read('workspace_topics', {}, 'background');
  await f.tick();
  f.rail.answer = ids => ids ? working(ids) : page();
  await f.tick(500);
  await topics;
  await f.tick(1499);
  assert.deepEqual(f.calls.map(c => c.name), ['outline_star_pages', 'workspace_topics', 'workspace_topics']);
  await f.tick(1);
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls.at(-1).at, 2000);
  assert.ok(f.rows().every(row => row.loaded && !row.error));
});

async function pressDuringMinuteRead(t, count) {
  const f = fixture(t, count);
  throughShell(f.rail);
  for (const delay of [0, 2000, 8000, 30000]) await f.tick(delay);
  const read = Promise.withResolvers();
  f.rail.answer = () => read.promise;
  await f.tick(60000);
  assert.equal(f.calls.at(-1).lane, 'background');
  const button = f.notice().querySelector('button');
  button.onclick();
  button.onclick();
  await f.tick();
  assert.equal(f.calls.length, 5);
  return { f, read };
}

test('two presses during a failed minute read send one foreground batch without another wait', async t => {
  const { f, read } = await pressDuringMinuteRead(t, 10);
  f.rail.answer = working;
  read.resolve({ error: { code: 'SERVER_BUSY', retryable: true } });
  await f.tick();
  assert.deepEqual(f.calls.slice(4).map(c => [c.at, c.lane, c.args.topic_ids.length]),
    [[100000, 'background', 10], [100000, 'foreground', 10]]);
  assert.ok(f.rows().every(row => row.loaded && !row.error));
  assert.equal(f.notice(), null);
  await f.tick(60000);
  assert.equal(f.calls.length, 6);
});

test('a pending press drops recovered, refused and retired topics when the minute read settles', async t => {
  const { f, read } = await pressDuringMinuteRead(t, 5);
  f.show(false, [f.parents[3]]);
  f.rail.answer = working;
  read.resolve(page([working(['t0']).items[0], { topic_id: 't1', error: { code: 'FORBIDDEN' } },
    ...['t2', 't3', 't4'].map(topic_id => ({ topic_id, ...busy }))]));
  await f.tick();
  assert.deepEqual(f.calls.slice(5).map(c => [c.lane, c.args.topic_ids]), [['foreground', ['t2', 't4']]]);
  assert.equal(f.notice(), null);
  assert.ok(f.rows().filter(row => row.id === 't3').every(row => row.stale && !row.loaded));
});

test('a failed foreground follow-up consumes the press and resumes quiet minute retries', async t => {
  const { f, read } = await pressDuringMinuteRead(t, 1);
  const manual = Promise.withResolvers();
  f.rail.answer = () => manual.promise;
  read.resolve(busy);
  await f.tick();
  assert.equal(f.calls.at(-1).lane, 'foreground');
  f.notice().querySelector('button').onclick();
  f.rail.answer = working;
  manual.resolve(busy);
  await f.tick(59999);
  assert.equal(f.calls.length, 6);
  assert.ok(f.notice());
  await f.tick(1);
  assert.deepEqual(f.calls.slice(6).map(c => [c.at, c.lane]), [[160000, 'background']]);
  assert.equal(f.notice(), null);
});

test('departing rows stop, re-enter on demand and never publish an offscreen reply', async t => {
  const f = fixture(t, 2);
  await f.tick();
  f.show(false, [f.parents[0]]);
  const read = Promise.withResolvers();
  f.rail.answer = () => read.promise;
  await f.tick(2000);
  assert.deepEqual(f.calls.at(-1).args.topic_ids, ['t1']);
  f.show(false);
  read.resolve(working(['t1']));
  await f.tick(90000);
  assert.equal(f.calls.length, 2);
  assert.ok(f.rows().every(row => row.stale && !row.busy && !row.stars.length));
  f.rail.answer = working;
  f.show(true);
  await f.tick();
  assert.deepEqual(f.calls.at(-1).args.topic_ids, ['t0', 't1']);
  assert.ok(f.rows().every(row => row.loaded && !row.error));
});

test('hiding the document cancels backoff and a return reloads only visible rows', async t => {
  const f = fixture(t, 2);
  await f.tick();
  f.show(false, [f.parents[1]]);
  f.doc.visibilityState = 'hidden'; f.rail.shown();
  await f.tick(90000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.rail.starRetryTimer, null);
  f.rail.answer = working;
  f.doc.visibilityState = 'visible'; f.rail.shown();
  await f.tick();
  assert.deepEqual(f.calls.map(c => c.args.topic_ids), [['t0', 't1'], ['t0']]);
});

test('More retries its exact continuation in the foreground without joining first pages', async t => {
  const f = fixture(t);
  f.rail.answer = working;
  await f.tick();
  const row = f.rows()[0];
  f.rail.answer = () => busy;
  await row.box.querySelector('button').onclick();
  assert.equal(row.box.querySelector('.ol-star-retry').text, "Couldn't load more · Retry");
  await f.tick(90000);
  assert.equal(f.calls.length, 2);
  f.rail.answer = () => page([{ topic_id: 't0', star: 7, dossier: { id: 'more' } }]);
  await row.box.querySelector('[data-retry]').onclick();
  assert.deepEqual(f.calls.slice(1).map(c => [c.name, c.args.cursor, c.lane]), Array(2).fill(['stars', 8, 'foreground']));
  assert.deepEqual(row.stars.map(s => s.star), [8, 7]);
  assert.equal(f.notice(), null);
});

test('recovery respects the 20-topic bound and prioritizes an explicit job in a mixed batch', async t => {
  const f = fixture(t, 21);
  await f.tick();
  await f.tick();
  f.rail.answer = working;
  await f.tick(2000);
  await f.tick();
  assert.deepEqual(f.calls.map(c => c.args.topic_ids.length), [20, 1, 20, 1]);
  assert.ok(f.rows().every(row => row.loaded));
  const read = f.rail.starPages, handles = f.rail.handles;
  const normal = read.first(handles, 'stars', 't0', () => true);
  const pressed = read.first(handles, 'image_stars', 't1', () => true, { foreground: true });
  await f.tick();
  await Promise.all([normal, pressed]);
  assert.equal(f.calls.length, 5);
  assert.equal(f.calls.at(-1).lane, 'foreground');
});

test('a mixed page retries only transient rows and never revisits permanent refusals or diagnostics', async t => {
  const f = fixture(t, 5);
  const codes = ['RESOURCE_NOT_CURRENT', 'FORBIDDEN', 'SESSION_REQUIRED', 'AUTHORITY_CHANGED', 'INVALID_ARGUMENT'];
  f.rail.answer = ids => page(ids.map((topic_id, i) => ({ topic_id, error: { code: codes[i] } })));
  await f.tick();
  assert.deepEqual([...f.rail.starLists[0].states.values()].map(row => row.error.kind),
    ['retry', 'forbidden', 'reconnect', 'authority', 'diagnostic']);
  f.rail.answer = working;
  await f.tick(2000);
  await f.tick(60000);
  assert.deepEqual(f.calls.slice(1).map(c => c.args.topic_ids), [['t0']]);
});

for (const disposition of ['no access', 'changed actor', 'folded parent', 'disconnected box', 'paused', 'reset']) {
  test('pending batch is retired on ' + disposition, async t => {
    const f = fixture(t);
    await f.tick();
    if (disposition === 'no access') f.rail.handles.topicReadAllowed = () => false;
    if (disposition === 'changed actor') f.rail.handles.bootstrap.actor = 'new reader';
    if (disposition === 'folded parent') f.parents[0].getClientRects = () => [];
    if (disposition === 'disconnected box') for (const row of f.rows()) row.box.remove();
    if (disposition === 'paused') f.rail.starsPaused = true;
    if (disposition === 'reset') for (const group of f.rail.starLists) group.reset();
    await f.tick(2000);
    assert.equal(f.calls.length, 1);
    assert.equal(f.rail.starRetryTimer, null);
    assert.ok(f.rows().every(row => row.stale));
  });
}

test('an old timer cannot paint or release the next run, including when the topic id is reused', async t => {
  const f = fixture(t);
  await f.tick();
  const read = Promise.withResolvers();
  f.rail.answer = () => read.promise;
  await f.tick(2000);
  for (const group of f.rail.starLists) {
    group.begin();
    group.reveal(group.states.get('t0'));
  }
  const owners = f.rows().map(row => row.busy);
  f.rail.answer = () => page([{ topic_id: 't0', stars: page(), memory_stars: page(), image_stars: page() }]);
  read.resolve(working(['t0']));
  await turn();
  f.rows().forEach((row, i) => {
    assert.equal(row.busy, owners[i]);
    assert.equal(row.stars.length, 0);
  });
  await f.tick();
  assert.ok(f.rows().every(row => row.loaded && !row.stars.length));
  assert.equal(f.rail.starRetryTimer, null);
});

for (const [kind, error] of [
  ['retryable answer', { code: 'TRY_LATER', retryable: true }],
  ['unconfirmed 5xx', { code: 'REQUEST_UNCONFIRMED', status: 502 }],
  ['unavailable 5xx', { code: 'CAPABILITIES_UNAVAILABLE', status: 503 }],
  ['cancelled read', new DOMException('cancelled', 'AbortError')],
]) test(kind + ' waits on the clock even if another read succeeds', async t => {
  const f = fixture(t);
  f.rail.answer = () => { throw error; };
  await f.tick();
  f.rail.answer = working;
  answered();
  await f.tick(1999);
  assert.equal(f.calls.length, 1);
  await f.tick(1);
  assert.equal(f.calls.length, 2);
  assert.ok(f.rows().every(row => row.loaded && !row.error));
});
