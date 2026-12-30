import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { prefetchNewBuild, takePrefetch, watchPrefetchDeparture } from '../web/new-build-prefetch.mjs';

const build = 'a'.repeat(20), other = 'b'.repeat(20);
const origin = 'https://example.test', dir = origin + '/b/' + build + '/';

async function record({ entries = {}, graph, confirmed = build, serverBuild = build, kind = 'cold', prefetch = null } = {}) {
  const head = graph ?? { querySelectorAll: () => [
    { src: dir + 'look.mjs' }, { href: dir + 'startup-look.mjs' }, { href: dir.replace(build, other) + 'app.mjs' },
  ] };
  const perf = {
    getEntriesByType: () => [{ startTime: 0 }],
    getEntriesByName: url => entries[url] ?? [],
  };
  const work = [], rows = [];
  const timing = new TopicOpeningTiming(kind, {
    doc: { head }, perf, prefetch, clock: () => 20, Observer: null, later: fn => work.push(fn),
  });
  timing.modulesRan(graph?.entry ?? dir + 'look.mjs', 19);
  timing.burstAnswered();
  const options = { topicId: 'topic', build, confirmedBuild: () => confirmed, serverBuild,
    messageCount: 2, current: () => true, send: row => rows.push(row) };
  timing.finish(options);
  timing.finish(options);
  for (const callback of work) await callback();
  assert.equal(rows.length, 1);
  return rows[0];
}

test('2123 cold startup uses the matching build, first entries and last startup dependency only', async () => {
  const entries = {
    [dir + 'look.mjs']: [{ responseEnd: 4 }],
    [dir + 'startup-look.mjs']: [{ responseEnd: 14 }],
    [dir + 'app.mjs']: [{ transferSize: 0, encodedBodySize: 91, responseEnd: 7 }, { transferSize: 600 }],
    [dir + 'startup-app.mjs']: [{ transferSize: 400, encodedBodySize: 100, responseEnd: 11.25 }],
    [dir + 'app.mjs?place=1']: [{ responseEnd: 17 }],
    [dir.replace(build, other) + 'app.mjs']: [{ responseEnd: 19 }],
  };
  const row = await record({ entries, prefetch: 'completed' });
  assert.equal(row.script_loaded_ms, 4);
  assert.deepEqual(row.startup, { build, prefetch: 'completed', dependencies_end_ms: 14,
    app: { transfer_bytes: 0, encoded_bytes: 91, response_end_ms: 7 },
    startup_app: { transfer_bytes: 400, encoded_bytes: 100, response_end_ms: 11.25 } });
  for (const changed of [{ kind: 'switch' }, { confirmed: other }, { serverBuild: other }, { serverBuild: null }])
    assert.ok(!('startup' in await record({ entries, prefetch: 'completed', ...changed })));
});

test('2123 missing and invalid resource values stay null independently of cache zeros', async () => {
  const entries = { [dir + 'app.mjs']: [{ encodedBodySize: 0, responseEnd: 0 }] };
  const row = await record({ entries });
  assert.deepEqual(row.startup, { build, prefetch: null, dependencies_end_ms: null,
    app: { transfer_bytes: null, encoded_bytes: 0, response_end_ms: 0 },
    startup_app: { transfer_bytes: null, encoded_bytes: null, response_end_ms: null } });
  entries[dir + 'app.mjs'] = [{ transferSize: -1, encodedBodySize: 0.5, responseEnd: 21 }];
  assert.deepEqual((await record({ entries })).startup.app, row.startup.startup_app);
});

test('2123 a later fetch of a missing startup chunk cannot supply its bytes', async () => {
  for (const times of [{ startTime: 21, responseEnd: 23 }, { startTime: 21 }, { responseEnd: 21 }, { startTime: -1 }]) {
    const entries = { [dir + 'app.mjs']: [{ transferSize: 999, encodedBodySize: 800, ...times }] };
    const { startup } = await record({ entries });
    assert.deepEqual(startup.app, { transfer_bytes: null, encoded_bytes: null, response_end_ms: null });
  }
  const { startup } = await record({ entries: { [dir + 'app.mjs']: [{ startTime: 1, transferSize: 0 }] } });
  assert.deepEqual(startup.app, { transfer_bytes: 0, encoded_bytes: null, response_end_ms: null });
});

function tab({ id = 'source', contents } = {}) {
  const data = new Map(contents);
  const navigation = Object.assign(new EventTarget(), { currentEntry: { id }, activation: { from: { id } } });
  const win = Object.assign(new EventTarget(), { data, navigation, location: { origin }, sessionStorage: {
    getItem: key => data.get(key), removeItem: key => data.delete(key), setItem: (key, value) => data.set(key, value),
  } });
  let request;
  watchPrefetchDeparture(win, (target, ...args) => target.addEventListener(...args), () => request);
  win.navigate = (status, sameDocument = false) => {
    const controller = new AbortController();
    request = status ? { build, status } : null;
    navigation.dispatchEvent(Object.assign(new Event('navigate'), {
      destination: { sameDocument, url: origin + '/?topic=next' }, signal: controller.signal,
    }));
    request = null;
    return controller;
  };
  win.hide = () => win.dispatchEvent(new Event('pagehide'));
  return win;
}

test('2123 a receipt requires the departing navigation entry and build, and is consumed once even on mismatch', () => {
  const win = tab();
  win.navigate('completed');
  win.hide();
  assert.equal(takePrefetch(tab({ contents: win.data, id: 'copy' }), build), null);
  assert.equal(takePrefetch(win, build), 'completed');
  assert.equal(takePrefetch(win, build), null);
  const mismatch = tab();
  mismatch.navigate('pending');
  mismatch.hide();
  assert.equal(takePrefetch(mismatch, other), null);
  assert.equal(takePrefetch(mismatch, build), null);
  for (const changes of [{ at: Date.now() + 60000 }, { status: 'invalid' }]) {
    const invalid = tab();
    invalid.navigate('failed');
    invalid.hide();
    const [[key, value]] = invalid.data;
    invalid.data.set(key, JSON.stringify({ ...JSON.parse(value), ...changes }));
    assert.equal(takePrefetch(invalid, build), null);
    assert.equal(invalid.data.size, 0);
  }
  const blocked = tab();
  Object.defineProperty(blocked, 'sessionStorage', { get() { throw Error('blocked'); } });
  blocked.navigate('completed');
  blocked.hide();
  assert.equal(takePrefetch(blocked, build), null);
});

test('2123 a restored source can neither retain nor issue the same receipt twice', () => {
  for (const next of [null, 'pending', 'completed']) {
    const win = tab();
    win.navigate('pending');
    win.hide();
    assert.equal(win.data.size, 1);
    // The destination never started its shell. Back restored the source,
    // possibly with the earlier prefetch still known in memory.
    win.navigate(next);
    win.hide();
    assert.equal(takePrefetch(win, build), null);
  }
});

test('2123 a cancelled departure cannot give a browser reload a fresh prefetch result', t => {
  const win = tab();
  const now = t.mock.method(Date, 'now', () => 1000);
  win.navigate('pending').abort();
  win.hide();
  assert.equal(win.data.size, 0);
  win.navigate('pending');
  win.navigate(); // browser reload with no intervening input on the page
  win.hide();
  assert.equal(win.data.size, 0);
  win.navigate('completed', true);
  win.hide();
  assert.equal(win.data.size, 0);
  win.navigate('pending');
  now.mock.mockImplementation(() => 62000);
  win.hide();
  assert.equal(takePrefetch(win, build), null, 'expiry starts at navigation, even if pagehide was delayed');
  const fresh = tab();
  fresh.navigate('completed');
  fresh.hide();
  assert.equal(takePrefetch(fresh, build), 'completed');
});

test('2123 visible prefetch tracks both chunks and preserves one attempt and the restricted-tab guard', async () => {
  for (const outcome of ['completed', 'failed', 'timed-out', 'missing']) {
    const hints = [];
    let timeout, requests = 0;
    const win = Object.assign(new EventTarget(), { location: { origin }, navigator: {},
      setTimeout: (fn, ms) => { assert.equal(ms, 15000); timeout = fn; }, clearTimeout() {} });
    const assets = outcome === 'missing' ? ['look.mjs', 'app.mjs'] : ['app.mjs', 'startup-app.mjs'];
    const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden',
      head: { append(link) { hints.push(link); } },
      createElement: name => name === 'template' ? { content: {
        querySelectorAll: () => assets.map(path => ({ getAttribute: () => dir + path })),
      } } : { setAttribute() {}, remove() {} },
    });
    const prefetch = prefetchNewBuild(doc, win, async () => {
      requests++;
      return new Response('<head></head>', { headers: { 'Content-Type': 'text/html' } });
    });
    assert.equal(prefetch.status(build), null);
    await prefetch(build);
    assert.equal(prefetch.status(build), 'skipped');
    assert.equal(requests, 0);
    doc.visibilityState = 'visible';
    const started = prefetch(build);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(hints.length, 2);
    hints[0].onload();
    await prefetch(build);
    assert.equal(prefetch.status(build), 'pending');
    if (outcome === 'timed-out') timeout();
    else if (outcome === 'failed') hints[1].onerror();
    else hints[1].onload();
    await started;
    await prefetch(build);
    assert.equal(prefetch.status(build), outcome === 'missing' ? 'failed' : outcome);
    assert.equal(requests, 1);
  }
});

function contentHead(parts, marker = build) {
  const imports = { '/': '/b/' + build + '/' };
  const files = ['app.mjs', ...parts];
  for (const name of files) {
    imports['/' + name] = imports['/c/' + name] = '/c/' + name.slice(0, -4) + '.abc123789def.mjs';
  }
  const paths = files.map(name => imports['/' + name]);
  return {
    entry: origin + paths[0], imports, paths,
    querySelector(selector) {
      if (selector === 'meta[name="aim-next-build"]') return { content: marker };
      if (selector === 'script[type="importmap"]') return { textContent: JSON.stringify({ imports }) };
    },
    querySelectorAll: () => paths.map(path => ({ href: origin + path, getAttribute: () => path })),
  };
}

const split = ['hot', 0, 1, 2, 3, 4, 5, 6, 7].map(id => 'startup-app-' + id + '.mjs');

test('content timing sums every mapped chunk once and keeps missing measurements unknown', async () => {
  const graph = contentHead(split);
  const entries = Object.fromEntries(graph.paths.map((path, index) => [origin + path, [{
    responseEnd: index + 1, transferSize: index, encodedBodySize: 2,
  }]]));
  const { startup } = await record({ graph, entries });
  assert.deepEqual(startup.app, { transfer_bytes: 0, encoded_bytes: 2, response_end_ms: 1 });
  assert.deepEqual(startup.startup_app, { transfer_bytes: 45, encoded_bytes: 18, response_end_ms: 10 });
  assert.equal(startup.dependencies_end_ms, 10);
  delete entries[origin + graph.paths[3]];
  const missing = await record({ graph, entries });
  assert.equal(missing.startup.startup_app.transfer_bytes, null);
  assert.equal(missing.startup.dependencies_end_ms, null);
  assert.ok(!('startup' in await record({ graph: contentHead(split, other), entries })));
});

test('content prefetch requires the advertised build and all its chunks, including the final split chunk', async () => {
  for (const scenario of ['single', 'split', 'missing', 'foreign', 'alias', 'stale']) {
    const graph = contentHead(scenario === 'single' ? ['startup-app.mjs'] : split, scenario === 'stale' ? other : build);
    if (scenario === 'missing') graph.paths.pop();
    if (scenario === 'foreign') graph.paths.push('/c/random.111111111111.mjs');
    if (scenario === 'alias') graph.imports['/c/app.mjs'] = '/c/app.222222222222.mjs';
    const hints = [];
    const win = Object.assign(new EventTarget(), { location: { origin }, navigator: {}, setTimeout, clearTimeout });
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible',
      head: { append(link) { hints.push(link.href); queueMicrotask(() => link.onload()); } },
      createElement: name => name === 'template' ? { content: graph } : { setAttribute() {}, remove() {} },
    });
    const prefetch = prefetchNewBuild(doc, win, async () =>
      new Response('<head></head>', { headers: { 'Content-Type': 'text/html' } }));
    await prefetch(build);
    const valid = ['single', 'split'].includes(scenario);
    assert.equal(prefetch.status(build), valid ? 'completed' : 'failed', scenario);
    assert.deepEqual(hints, valid || scenario === 'missing' ? graph.paths : [], scenario);
  }
});
