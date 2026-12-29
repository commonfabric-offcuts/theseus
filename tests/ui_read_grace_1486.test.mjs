import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Api, AttemptError } from '../web/api.mjs';
import { checkedView } from '../web/freshness.mjs';
import { displayRead, displayView, LiveReads, ReadNotices } from '../web/read-notices.mjs';
import { oneAtATime, Shell } from '../web/in-place-navigation.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { TopicSharedLinks } from '../web/topic-shared-links.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
const fault = status => new AttemptError('lost read', status,
  status === 500 ? { error: { code: 'REQUEST_UNCONFIRMED' } } : null);

function fixture(t, gap = () => false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const doc = miniDocument(), make = doc.createElement;
  doc.createElement = tag => Object.defineProperties(make(tag), {
    ownerDocument: { value: doc }, parentElement: { get() { return this.parent; } },
  });
  doc.getElementById = id => doc.byId(id);
  const host = doc.byId('page-notices'), notices = new ReadNotices(host, () => true, gap);
  t.after(() => notices.dispose());
  const wait = async ms => { t.mock.timers.tick(ms); await turn(); };
  return { doc, host, notices, api: { readNotices: notices }, wait };
}

for (const status of [0, 502, 500]) {
  test('1486 a transient ' + status + ' leaves no display or live notice, even when moving to Reader', async t => {
    const { api, doc, host, wait, notices } = fixture(t);
    let attempts = 0, liveAttempts = 0;
    const result = displayRead(api, 'pipeline', {}, async () => {
      if (!attempts++) throw fault(status);
      return 'pipeline';
    });
    result.catch(() => {}); // Dispose may cancel the read if a preceding assertion fails.
    const live = new LiveReads(notices, async () => {
      if (!liveAttempts++) throw fault(status);
      return 'feed';
    }, () => true);
    const refresh = read => read('topic_messages', {});
    await assert.rejects(live.run(refresh), { status });
    await turn();
    assert.equal(host.children.length, 0);
    const reader = doc.byId('reader-updates');
    notices.place(reader);
    assert.equal(reader.children.length, 0);
    assert.equal(await live.run(refresh), 'feed');
    await wait(750);
    assert.equal(attempts, 2);
    assert.equal(await result, 'pipeline');
    assert.equal(notices.rows.size, 0);
    await wait(5000);
    assert.equal(reader.children.length, 0);
    assert.equal(attempts, 2);
    assert.equal(liveAttempts, 2);
  });
}

test('1486 the first two seconds stay quiet even when invalidations race live retries', async t => {
  const { host, notices, wait } = fixture(t);
  let recovered = false;
  const live = new LiveReads(notices, async () => {
    if (!recovered) throw fault(502);
    return 'fresh';
  }, () => true);
  const refresh = read => read('knowledge', {});
  for (const ms of [0, 500, 1000, 490]) {
    await wait(ms);
    await assert.rejects(live.run(refresh), { status: 502 });
    assert.equal(host.children.length, 0);
  }
  await wait(1500);
  assert.equal(host.children.length, 0, 'elapsed time alone must not mount a stale error');
  await assert.rejects(live.run(refresh), { status: 502 });
  const [row] = notices.rows.values();
  assert.equal(host.children[0].textContent, 'Couldn’t refresh Knowledge.');
  await row.button.onclick();
  assert.equal(host.children[0], row.line);
  recovered = true;
  await row.button.onclick();
  assert.equal(await live.run(refresh), 'fresh');
  assert.equal(host.children.length, 0);
});

test('1486 a brief release gap recovers silently, a continuing outage remains actionable', async t => {
  const { api, notices, host, wait } = fixture(t, () => true);
  let recovered = false, attempts = 0;
  const read = async () => {
    attempts++;
    if (!recovered) throw fault(502);
    return 'done';
  };
  for (const brief of [true, false]) {
    recovered = false;
    const result = displayRead(api, 'pipeline', {}, read);
    result.catch(() => {});
    await turn();
    await wait(750);
    await wait(1500);
    assert.equal(host.children.length, 0);
    recovered = brief;
    await wait(1500);
    if (!brief) {
      const [row] = notices.rows.values();
      assert.equal(host.children[0].textContent, 'Couldn’t refresh the pipeline.');
      await row.button.onclick();
      assert.equal(host.children.length, 1);
      assert.equal(row.button.getAttribute('aria-disabled'), null);
      recovered = true;
      await row.button.onclick();
    }
    assert.equal(await result, 'done');
    assert.equal(host.children.length, 0);
  }
  assert.equal(attempts, 10);
});

test('1486 retiring a quiet owner stops retries and a terminal refusal returns immediately', async t => {
  const { api, notices, host, wait } = fixture(t);
  const scope = new AbortController();
  let calls = 0;
  const read = async () => { calls++; throw fault(0); };
  const result = displayRead(api, 'for_you', {}, read, { signal: scope.signal });
  result.catch(() => {});
  await turn();
  assert.equal(host.children.length, 0);
  scope.abort();
  await assert.rejects(result, { name: 'AbortError' });
  await wait(5000);
  assert.equal(calls, 1);
  const refusal = new AttemptError('denied', 403, { error: { code: 'FORBIDDEN' } });
  const terminal = displayRead(api, 'topic', {}, async () => { if (++calls === 2) throw fault(502); throw refusal; });
  const rejected = assert.rejects(terminal, error => error === refusal);
  await turn();
  await wait(750);
  await rejected;
  assert.equal(notices.rows.size, 0);
  assert.equal(host.children.length, 0);
});

test('1486 a quiet retry can confirm recovery on the background connection', async t => {
  const { api, wait, host } = fixture(t);
  const classes = [];
  api.connectionGate = () => true;
  api.view = async (name, args, { readClass }) => {
    classes.push(readClass);
    if (classes.length === 1) throw fault(502);
    return 'reconnected';
  };
  const result = displayView(api, 'topic_opening', {}, { readClass: 'foreground' });
  result.catch(() => {});
  await turn();
  assert.equal(host.children.length, 0);
  await wait(750);
  assert.equal(await result, 'reconnected');
  assert.deepEqual(classes, ['foreground', 'background']);
});

// Exercise both adapters between ThingsRail and the actual transport.
const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
const start = app.indexOf('view: async (name, args, readClass', app.indexOf('function readyRails('));
const readyView = new Function('api', 'bootstrap', 'checkedView',
  'return ({' + app.slice(start, app.indexOf('    open: (target, title, from)', start)) + '}).view;');

test('1822 the actual rail adapter labels sidebar checks independently of scope', async () => {
  const calls = [];
  const api = new Api('test', async (url, { headers }) => {
    calls.push([headers['X-AIM-Read-Class'], headers['X-AIM-Read-Cause']]);
    return Response.json({ instance_id: 'i' });
  });
  const view = readyView(api, { instance_id: 'i' }, checkedView);
  for (const kind of ['actor', 'workspace', 'topic'])
    await view('changes', { scope: { kind, id: 'private' } });
  await view('workspace_counts', {});
  assert.deepEqual(calls, [
    ['background', 'sidebar_check'], ['background', 'sidebar_check'], ['background', 'sidebar_check'],
    ['background', 'rail_view'],
  ]);
});

test('1486 a scoped rail read keeps its trigger and busy owner, and retirement aborts the pipeline fetch', async t => {
  const { notices, doc, host } = fixture(t);
  const requests = [], options = [], timers = [];
  const api = new Api('test', (url, init) => {
    requests.push(init);
    if (requests.length === 1) return new Response(JSON.stringify({ error: { code: 'SERVER_BUSY' } }), { status: 503 });
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  api.pause = async (ms, signal) => { timers.push(signal); };
  api.readNotices = notices;
  const view = api.view.bind(api);
  api.view = (name, args, opts) => { options.push(opts); return view(name, args, opts); };
  const shell = Object.assign(Object.create(Shell.prototype), { page: {}, route: () => null, listeners: [], inTurn: f => f() });
  shell.ready({ api, view: readyView(api, { instance_id: 'i' }, checkedView),
    workspaceId: 'w', topic: { id: 't', kind: 'conversation' } }, { deferNavigation: true });
  doc.visibilityState = 'visible';
  const rail = Object.assign(Object.create(ThingsRail.prototype), {
    handles: shell.handles, host, doc, holder: host, serial: 0, readingVisible: () => true,
    topicPlace: () => ({ id: 't' }), readPlace: async () => ({}), paint: () => assert.fail('stale rail painted'),
  });
  const loading = rail.load('recorded');
  await turn();
  assert.equal(options[0].openingTrigger, 'recorded');
  assert.equal(options[0].readClass, 'foreground');
  assert.equal(options[0].signal, rail.readScope.signal);
  assert.equal(options[0].whileBusy(), true);
  assert.deepEqual(timers, [rail.readScope.signal]);
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].body).name, 'pipeline');
  rail.retireReads();
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(options[0].whileBusy(), false);
  assert.equal(await loading, true);
  assert.equal(options.length, 1, 'the queued tools read was dropped');
  assert.equal(notices.rows.size, 0);
});

test('1486 queued reads skip an old run, outline triggers survive both paths, and menus remain shareable', async () => {
  const hold = Promise.withResolvers(), calls = [];
  const shell = Object.assign(Object.create(Shell.prototype), {
    page: {}, route: () => null, listeners: [], inTurn: f => hold.promise.then(f),
  });
  const api = { view: async (name, args, opts) => { calls.push(opts); return { instance_id: 'i' }; } };
  const handles = { view: readyView(api, { instance_id: 'i' }, checkedView), workspaceId: 'w', prioritizeTopicList: () => true };
  shell.ready(handles, { deferNavigation: true });
  const stale = shell.handles.view('pipeline', {}, 'foreground', () => true, 'initial');
  shell.ready(handles, { deferNavigation: true });
  hold.resolve();
  await assert.rejects(stale, { name: 'Superseded' });
  assert.equal(calls.length, 0);
  await shell.view('workspace_topics', { workspace_id: 'w' }, 'foreground', () => true, 'recorded');
  await shell.view('workspace_topics', { workspace_id: 'z' }, 'background', () => true, 'folder-sync');
  await shell.handles.view('operation', {}, 'foreground');
  await shell.view('conversation', {}, 'foreground');
  assert.deepEqual(calls.map(c => c.openingTrigger), ['recorded', 'folder-sync', undefined, undefined]);
  assert.ok(calls.every(call => call.whileBusy === undefined));
});

for (const name of ['outcome_light', 'workspace_topics']) {
  test('1486 a busy ' + name + ' outline read yields its turn to a different rail request', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const order = [];
    const api = new Api('test', async (url, init) => {
      const { name } = JSON.parse(init.body);
      order.push(name);
      if (order.length === 1) return new Response(JSON.stringify({ error: { code: 'SERVER_BUSY' } }), { status: 503 });
      return new Response(JSON.stringify({ instance_id: 'i' }));
    });
    const shell = Object.assign(Object.create(Shell.prototype), {
      page: {}, route: () => null, listeners: [], inTurn: oneAtATime(),
    });
    shell.ready({ view: readyView(api, { instance_id: 'i' }, checkedView) }, { deferNavigation: true });
    const first = name === 'outcome_light' ? shell.view(name, {}, 'foreground')
      : shell.view(name, {}, 'background', () => true, 'folder-sync');
    const second = shell.handles.view('conversation', {}, 'foreground');
    await turn();
    assert.deepEqual(order, [name, 'conversation']);
    t.mock.timers.tick(500);
    await Promise.all([first, second]);
    assert.deepEqual(order, [name, 'conversation', name]);
  });
}

for (const readClass of ['background', 'foreground']) {
  test('1486 a busy ' + readClass + ' pipeline yields to a healthy foreground menu between attempts', async () => {
    const first = Promise.withResolvers(), resume = Promise.withResolvers();
    const order = [], pauses = [], scope = new AbortController();
    const api = new Api('test', async (url, init) => {
      const { name } = JSON.parse(init.body);
      order.push(name);
      if (name === 'pipeline' && pauses.length < 6) {
        if (!pauses.length) await first.promise;
        return Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503 });
      }
      return Response.json({ instance_id: 'i', name });
    }, async (ms, signal) => {
      pauses.push(signal);
      await resume.promise;
    });
    const turns = [];
    const shell = Object.assign(Object.create(Shell.prototype), {
      page: {}, route: () => null, listeners: [], inTurn: oneAtATime(busy => turns.push(busy)),
    });
    shell.ready({ view: readyView(api, { instance_id: 'i' }, checkedView) }, { deferNavigation: true });
    const pipeline = shell.handles.view('pipeline', { section: 'now' }, readClass, () => true, 'recorded', scope.signal);
    await turn();
    let answered = false;
    const menu = shell.handles.view('unfollow_preview', { workspace_id: 'w' }, 'foreground')
      .then(answer => { answered = answer.name === 'unfollow_preview'; });
    await turn();
    const activeOrder = order.slice();
    first.resolve();
    await turn();
    const duringPause = { answered, order: order.slice(), pauses: pauses.length };
    resume.resolve();
    await Promise.all([pipeline, menu]);
    assert.deepEqual(activeOrder, ['pipeline'], 'actual attempts still serialize across rails');
    assert.deepEqual(duringPause, { answered: true, order: ['pipeline', 'unfollow_preview'], pauses: 1 });
    assert.deepEqual(pauses, Array(6).fill(scope.signal));
    assert.deepEqual(order.slice(2), Array(6).fill('pipeline'));
    assert.equal(turns.at(-1), false);
  });
}

test('1486 retiring a scoped rail while queued drops the attempt before transport', async () => {
  const held = Promise.withResolvers(), scope = new AbortController();
  const api = new Api('test', async () => assert.fail('retired pipeline reached transport'));
  const shell = Object.assign(Object.create(Shell.prototype), {
    page: {}, route: () => null, listeners: [], inTurn: oneAtATime(),
  });
  shell.ready({ view: readyView(api, { instance_id: 'i' }, checkedView) }, { deferNavigation: true });
  const blocker = shell.inTurn(() => held.promise);
  const queued = shell.handles.view('pipeline', {}, 'background', () => true, 'recorded', scope.signal);
  await turn();
  scope.abort();
  held.resolve();
  await blocker;
  await assert.rejects(queued, { name: 'Superseded' });
});

test('1822 topic link refreshes through the page adapter keep their own cause', async () => {
  const calls = [];
  const api = new Api('test', async (url, { body, headers }) => {
    const { name, args } = JSON.parse(body);
    calls.push([name, headers['X-AIM-Read-Class'], headers['X-AIM-Read-Cause']]);
    return Response.json({ instance_id: 'i', topic_id: args.topic_id, items: [], next_cursor: null });
  });
  const begin = app.indexOf('read: async (args, current)', app.indexOf('new TopicSharedLinks('));
  const read = new Function('api', 'bootstrap', 'checkedView', 'displayView',
    'return ({' + app.slice(begin, app.indexOf('    changed: options =>', begin)) + '}).read;');
  const links = new TopicSharedLinks({ topicId: 't-private', limit: 5, current: () => true,
    changed: () => {}, read: read(api, { instance_id: 'i' }, checkedView, displayView) });
  await links.start();
  await links.refresh();
  assert.deepEqual(calls, [['topic_links', 'background', 'topic_links'], ['topic_links', 'background', 'topic_links']]);
});

function deferredReaders() {
  const calls = [];
  const api = new Api('test', async (url, { body, headers }) => {
    const { name, args } = JSON.parse(body);
    calls.push([name, headers['X-AIM-Read-Class'], headers['X-AIM-Read-Cause']]);
    return Response.json({ instance_id: 'i', ...args, key: 'tag', pulse: null,
      items: [], next_cursor: null, commit_seq: 3 });
  });
  const code = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
  const reader = (from, to) => {
    const start = app.indexOf('read: ', app.indexOf(from));
    return app.slice(start + 'read: '.length, app.indexOf(to, start));
  };
  const registry = { cleanup: { list: read => read({ readClass: 'background' }) } };
  const build = new Function('api', 'registry', 'checkedView', `
    const bootstrap = { instance_id: 'i' }, topic = { id: 't-private' }, stackFeed = null;
    const views = {}, listAccessEpoch = 1, openDossierPage = () => true, pressHold = { over() {} };
    const validDossierCounts = () => {}, dossierCursor = value => value === null;
    const anchorWatch = null;
    ${code('function trackFeedPanel(', 'function finishWaitingLanding(')}
    ${code('async function readRecordCover(', 'function feedOf()')}
    ${code('async function readOpenDossiers(', 'function leaveDockNotices()')}
    ${code('const pipelineView = async', '// The pipeline page names')}
    return { readOpenDossiers, readRecordCover,
      topicReader: ${reader('const wheelOptions = {', ', nameOf: displayActor')},
      outcomeReader: ${reader('outcomeWheelhouse = new TopicWheelhouse(', ', openComingUp')} };
  `);
  return { ...build(api, registry, checkedView), calls };
}

test('1822 deferred wheelhouse reads retain their cause without labelling cover revisions', async () => {
  const { readWheelhouse } = await import('../web/wheelhouse.mjs');
  const { calls, topicReader, outcomeReader, readRecordCover } = deferredReaders();
  for (const options of [{ topicId: 't-private', read: topicReader }, { workspaceId: 'w-private', read: outcomeReader }]) {
    await readWheelhouse({ ...options, current: () => true });
  }
  await readRecordCover('dossier_cover_revisions', { message_id: 'm-private' });
  assert.deepEqual(calls, [['topic_pulse', 'background', 'wheelhouse'], ['outcome_pulse', 'foreground', 'wheelhouse'],
    ['dossier_cover_revisions', 'background', 'other']]);
});

test('1822 both open dossier rail readers keep the fixed cause after invalidation', async () => {
  const { calls, readOpenDossiers } = deferredReaders();
  const current = () => true;
  for (const tag of [null, { key: 'tag', name: 'private filter' }]) {
    await readOpenDossiers({ limit: 20 }, current, tag, { whileBusy: current });
  }
  assert.deepEqual(calls, [['topic_open_dossiers', 'background', 'open_dossiers'],
    ['topic_open_dossiers_by_tag', 'background', 'open_dossiers']]);
});

test('1819 folder clicks pass held syncs one at a time and drop obsolete requests', async () => {
  const busy = [], calls = [], sync = Promise.withResolvers(), click = Promise.withResolvers();
  const shell = new Shell({ doc: { documentElement: { toggleAttribute: (_, value) => busy.push(value) } } });
  shell.handles = {};
  shell.read = async (name, args, readClass) => {
    calls.push([args.folder_id, readClass]);
    if (args.folder_id === 'a') await sync.promise;
    if (args.folder_id === 'b') await click.promise;
    return args.folder_id;
  };
  const view = (folder_id, readClass = 'foreground', current) =>
    shell.view('workspace_topics', { workspace_id: 'w', folder_id }, readClass, current);
  const background = Array.from({ length: 4 }, () => view('a', 'background'));
  await turn();
  let current = true;
  const late = view('b', 'foreground', () => current);
  const stale = view('c', 'foreground', () => current);
  const fresh = view('d');
  await turn();
  assert.deepEqual(calls, [['a', 'background'], ['b', 'foreground']]);
  current = false;
  click.resolve();
  await Promise.all([assert.rejects(late, { name: 'Superseded' }), assert.rejects(stale, { name: 'Superseded' })]);
  assert.equal(await fresh, 'd');
  assert.deepEqual(calls.slice(2), [['d', 'foreground']]);
  assert.equal(busy.at(-1), true, 'the background turn is still held');
  sync.resolve();
  await Promise.all(background);
  assert.deepEqual(calls.slice(3), Array(3).fill(['a', 'background']));
  assert.equal(busy.at(-1), false);
});

test('1819 a busy folder click yields to the next folder and retries through the real API', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const order = [];
  const api = new Api('test', async (url, init) => {
    order.push(JSON.parse(init.body).args.folder_id);
    if (order.length === 1) return new Response(JSON.stringify({ error: { code: 'SERVER_BUSY' } }), { status: 503 });
    return new Response(JSON.stringify({ instance_id: 'i' }));
  });
  const shell = new Shell();
  shell.handles = {};
  shell.read = readyView(api, { instance_id: 'i' }, checkedView);
  const view = folder_id => shell.view('workspace_topics', { workspace_id: 'w', folder_id }, 'foreground');
  const first = view('a'), second = view('b');
  await turn();
  assert.deepEqual(order, ['a', 'b']);
  shell.handles = {}; // The outline still owns the read while the page changes during backoff.
  t.mock.timers.tick(500);
  await Promise.all([first, second]);
  assert.deepEqual(order, ['a', 'b', 'a']);
});

test('1819 current folder reads survive a page change and queued clicks use the new page', async () => {
  const shell = Object.assign(new Shell(), { page: {}, route: () => null });
  const held = Promise.withResolvers(), sent = [];
  const ready = (page, result) => shell.ready({ view: async (name, args) => {
    sent.push([page, args.folder_id]);
    return result;
  } }, { deferNavigation: true });
  ready('first', held.promise);
  const open = folder_id => shell.view('workspace_topics', { workspace_id: 'w', folder_id }, 'foreground', () => true);
  const reading = open('a'), queued = open('b');
  await turn();
  assert.deepEqual(sent, [['first', 'a']]);
  ready('second', 'new rows');
  held.resolve('first rows');
  assert.deepEqual(await Promise.all([reading, queued]), ['first rows', 'new rows']);
  assert.deepEqual(sent, [['first', 'a'], ['second', 'b']]);
});
