import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { prefetchNewBuild, takePrefetch, watchPrefetchDeparture } from '../web/new-build-prefetch.mjs';

const build = 'a'.repeat(20), other = 'b'.repeat(20);
const origin = 'https://example.test', dir = origin + '/b/' + build + '/';

const chunks = ['hot', 0, 1, 2, 3, 4, 5, 6, 7].map(id => 'startup-app-' + id + '.mjs');

async function record({ entries = {}, confirmed = build, serverBuild = build, kind = 'cold', prefetch = null } = {}) {
  const head = { querySelectorAll: () => [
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
  timing.modulesRan(dir + 'look.mjs', 19);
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
    ...Object.fromEntries(chunks.map((name, i) => [dir + name, [
      { transferSize: i * 10, encodedBodySize: 10, responseEnd: 11.25 - i },
      { transferSize: 9999, encodedBodySize: 9999, responseEnd: 19 },
    ]])),
    [dir + 'app.mjs?place=1']: [{ responseEnd: 17 }],
    [dir.replace(build, other) + 'app.mjs']: [{ responseEnd: 19 }],
  };
  const row = await record({ entries, prefetch: 'completed' });
  assert.equal(row.script_loaded_ms, 4);
  assert.deepEqual(row.startup, { build, prefetch: 'completed', dependencies_end_ms: 14,
    app: { transfer_bytes: 0, encoded_bytes: 91, response_end_ms: 7 },
    startup_app: { transfer_bytes: 360, encoded_bytes: 90, response_end_ms: 11.25 } });
  for (const changed of [{ kind: 'switch' }, { confirmed: other }, { serverBuild: other }, { serverBuild: null }])
    assert.ok(!('startup' in await record({ entries, prefetch: 'completed', ...changed })));
});

test('a missing or invalid part never becomes a partial byte or time total', async () => {
  const entries = Object.fromEntries(['app.mjs', 'look.mjs', 'startup-look.mjs', ...chunks].map(name =>
    [dir + name, [{ transferSize: 0, encodedBodySize: 1, responseEnd: 4 }]]));
  const part = entries[dir + chunks[5]][0];
  part.encodedBodySize = -1;
  assert.deepEqual((await record({ entries })).startup.startup_app,
    { transfer_bytes: 0, encoded_bytes: null, response_end_ms: 4 });
  part.responseEnd = 22;
  const { startup } = await record({ entries });
  assert.deepEqual(startup.startup_app, { transfer_bytes: null, encoded_bytes: null, response_end_ms: null });
  assert.equal(startup.dependencies_end_ms, null);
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

test('2123 visible prefetch tracks all app chunks and preserves one attempt and the restricted-tab guard', async () => {
  for (const outcome of ['completed', 'failed', 'timed-out', 'missing', 'legacy']) {
    const hints = [];
    let timeout, requests = 0;
    const win = Object.assign(new EventTarget(), { location: { origin }, navigator: {},
      setTimeout: (fn, ms) => { assert.equal(ms, 15000); timeout = fn; }, clearTimeout() {} });
    const assets = outcome === 'legacy' ? ['app.mjs', 'startup-app.mjs'] : ['app.mjs', ...chunks];
    if (outcome === 'missing') assets[4] = 'look.mjs';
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
    for (let i = 0; i < assets.length - 1; i++) {
      assert.equal(prefetch.status(build), 'pending');
      hints[i].onload();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(hints.length, assets.length);
    await prefetch(build);
    assert.equal(prefetch.status(build), 'pending');
    if (outcome === 'timed-out') timeout();
    else if (outcome === 'failed') hints.at(-1).onerror();
    else hints.at(-1).onload();
    await started;
    await prefetch(build);
    const expected = { missing: 'failed', legacy: 'completed' };
    assert.equal(prefetch.status(build), expected[outcome] ?? outcome);
    assert.equal(requests, 1);
  }
});
