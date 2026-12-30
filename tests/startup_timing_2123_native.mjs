import { pageGraph, assetPath, servedGraph } from './served_modules.mjs';
// Run from the source under test. Arguments are an output folder, chromium
// or webkit, and optionally --control when serving the earlier checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fixtureControl } from './fixture_control.mjs';

const [folder, engine] = process.argv.slice(2), base = process.argv.includes('--control');
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(folder, { recursive: true });
const alternate = await mkdtemp(resolve(folder, 'alternate-'));
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(child);
const notes = { engine, base, openings: [], errors: [], hints: [] };
const key = 'aim-next.startup-prefetch.v1';
let browser, facts;

function chunks(graph) {
  const files = Object.keys(graph.imports).filter(key => /^\/startup-app(?:-[^/]+)?\.mjs$/.test(key));
  return files.length ? files.map(key => key.slice(1)) : ['startup-app.mjs'];
}

async function stored(page, action, label, expected = null) {
  const response = page.waitForResponse(reply => {
    const request = reply.request();
    if (!reply.url().endsWith('/api/command') || request.method() !== 'POST') return false;
    const call = request.postDataJSON();
    return call.kind === 'performance.record' && call.args.records.some(row => row.kind === 'topic_open');
  });
  const [receipt] = await Promise.all([response, action()]);
  assert.equal(receipt.status(), 200);
  const posted = receipt.request().postDataJSON().args.records.find(row => row.kind === 'topic_open');
  const result = await fetch(facts.origin + '/api/view', { method: 'POST',
    headers: { Origin: facts.origin, Authorization: 'Bearer ' + facts.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'topic_open_timings', args: {} }) });
  const saved = (await result.json()).items.find(row => row.id === posted.id);
  assert.ok(saved, label + ' stored');
  assert.deepEqual(saved.startup, posted.startup);
  assert.equal(saved.opening, 'cold');
  // Recording the first paint does not finish the document's other reads.
  // Drain them before the next reload, tab close or fixture server stop.
  await page.waitForLoadState('networkidle');
  const graph = await page.evaluate(pageGraph);
  assert.equal(graph.build, saved.build);
  const raw = await page.evaluate(({ imports }) => {
    const names = new Map(Object.entries(imports).filter(([key]) => !key.startsWith('/c/'))
      .map(([key, path]) => [path, key.slice(1)]));
    const dependencies = {};
    for (const node of document.head.querySelectorAll('script[type="module"][src], link[rel="modulepreload"][href]')) {
      const url = node.src || node.href;
      const path = new URL(url).pathname;
      const name = names.get(path) ?? (path.startsWith(imports['/']) ? path.slice(imports['/'].length) : null);
      if (!name) throw Error('Unexpected startup URL ' + path);
      const item = performance.getEntriesByName(url, 'resource')[0];
      dependencies[name] = { transfer_bytes: item?.transferSize ?? null,
        encoded_bytes: item?.encodedBodySize ?? null, response_end_ms: item?.responseEnd ?? null };
    }
    return dependencies;
  }, graph);
  notes.openings.push({ label, build: saved.build, startup: saved.startup, raw, id: saved.id });
  console.log(label, saved.build, JSON.stringify(saved.startup ?? null));
  if (base) return assert.ok(!('startup' in saved));
  const startup = saved.startup;
  assert.equal(startup.build, saved.build);
  assert.equal(startup.prefetch, expected, label);
  assert.deepEqual(startup.app, raw['app.mjs']);
  const parts = chunks(graph).map(name => raw[name]);
  for (const field of ['transfer_bytes', 'encoded_bytes', 'response_end_ms']) {
    const values = parts.map(part => part[field]);
    const combined = field === 'response_end_ms' ? Math.max(...values) : values.reduce((a, b) => a + b, 0);
    assert.equal(startup.startup_app[field], values.includes(null) ? null : combined, field);
  }
  const ends = Object.values(raw).map(entry => entry.response_end_ms);
  assert.equal(startup.dependencies_end_ms, ends.includes(null) ? null : Math.max(...ends));
  if (label === 'cold') for (const part of [startup.app, startup.startup_app]) {
    assert.ok(part.transfer_bytes > 0 && part.encoded_bytes > 0 && part.response_end_ms > 0);
  }
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), key), null);
}

async function changeBuild(page, reload) {
  await page.evaluate(async () => { window.testShell = (await import('/in-place-navigation.mjs')).shell; });
  const from = await page.evaluate(() => testShell.build);
  await control({ method: 'server_stop' });
  const next = await control({ method: 'server_start', ...(reload && { web: alternate }) });
  assert.equal(next.origin, facts.origin);
  facts.token = next.token;
  const { build } = await (await fetch(facts.origin + '/api/build')).json();
  assert.notEqual(from, build);
  const graph = await servedGraph(facts.origin);
  assert.equal(graph.build, build);
  const hints = await page.evaluate(async ({ build, reload }) => {
    const before = new Set(document.head.querySelectorAll('link[rel=modulepreload]'));
    testShell.confirmBuild(build);
    await testShell.prefetchBuild(build);
    if (reload) testShell.page.updated(() => testShell.leave());
    return [...document.head.querySelectorAll('link[rel=modulepreload]')]
      .filter(node => !before.has(node)).map(node => new URL(node.href).pathname);
  }, { build, reload });
  notes.hints.push(hints);
  for (const file of ['app.mjs', ...chunks(graph)])
    assert.equal(hints.filter(path => path === assetPath(graph, file)).length, 1, file);
  if (reload) {
    await page.locator('.connection-dot').click();
    await stored(page, () => page.getByRole('button', { name: 'Reload', exact: true }).click(), 'Reload', 'completed');
  } else {
    const disclosure = page.locator('#outline [data-workspace-id="w1"] .ol-disclosure[aria-expanded="false"]');
    if (await disclosure.count()) await disclosure.click();
    const link = page.locator('#outline a[data-topic-id="away2123"]');
    await stored(page, () => link.click(), 'topic click', 'completed');
    assert.equal(new URL(page.url()).searchParams.get('topic'), 'away2123');
  }
  assert.equal(notes.openings.at(-1).build, build);
}

try {
  await cp('web', alternate, { recursive: true });
  // Mutate exactly one served facade without invalidating the archive's
  // source digest. Other module bytes, including every chunk, stay identical.
  const archive = resolve(alternate, 'startup-modules.json.gz');
  const packed = JSON.parse(gunzipSync(await readFile(archive)));
  assert.ok(packed.files['app.mjs']);
  packed.files['app.mjs'] += '\n// One changed entry module.\n';
  await writeFile(archive, gzipSync(JSON.stringify(packed)));
  facts = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'here2123', title: 'Start here' }, { id: 'away2123', title: 'Visit next' },
  ] });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  notes.version = browser.version();
  const context = await browser.newContext();
  context.setDefaultTimeout(15000);
  context.on('page', tab => tab.on('pageerror', error => notes.errors.push(error.message)));
  await context.addInitScript(({ origin, key }) => {
    if (location.origin === origin) window.copiedReceipt = Boolean(sessionStorage.getItem(key));
  }, { origin: facts.origin, key });
  const page = await context.newPage();
  const url = facts.origin + '/?topic=here2123';
  await stored(page, () => page.goto(url), 'cold');
  if (!base) {
    // Reload the original tab without prefetch. A separate tab can have
    // a separate memory cache, even within the same WebKit context.
    const before = await page.evaluate(pageGraph);
    await control({ method: 'server_stop' });
    const next = await control({ method: 'server_start', web: alternate });
    assert.equal(next.origin, facts.origin);
    facts.token = next.token;
    await stored(page, () => page.reload(), 'one changed module');
    const after = await page.evaluate(pageGraph);
    assert.notEqual(before.build, after.build);
    const { startup, raw } = notes.openings.at(-1);
    assert.ok(startup.app.transfer_bytes > 0);
    assert.equal(startup.startup_app.transfer_bytes, 0);
    for (const [name, resource] of Object.entries(raw)) {
      assert.equal(assetPath(before, name) !== assetPath(after, name), name === 'app.mjs', name);
      if (name !== 'app.mjs') assert.equal(resource.transfer_bytes, 0, name);
    }
    await control({ method: 'server_stop' });
    facts.token = (await control({ method: 'server_start' })).token;
    await stored(page, () => page.reload(), 'restored build');
    assert.equal((await page.evaluate(pageGraph)).build, before.build);
  }
  await changeBuild(page, true);
  await stored(page, () => page.reload(), 'repeat');
  const other = await context.newPage();
  await stored(other, () => other.goto(url), 'second tab');
  await other.close();
  await page.bringToFront();
  await page.evaluate(([k, build]) => {
    sessionStorage.setItem(k, JSON.stringify({ build, from: navigation.currentEntry.id, at: Date.now(), status: 'completed' }));
  }, [key, (await page.evaluate(pageGraph)).build]);
  const [copy] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.open('about:blank'); })]);
  await stored(copy, () => copy.goto(url), 'opener copy');
  assert.equal(await copy.evaluate(() => window.copiedReceipt), true);
  await copy.close();
  await page.bringToFront();
  // A restored source can still contain an observation the destination never read.
  await stored(page, () => page.reload(), 'unconsumed');
  assert.equal(await page.evaluate(() => window.copiedReceipt), base);
  await page.evaluate(([k, build]) => {
    // Seed after the real departure handler so the incoming reader sees a stale record.
    window.addEventListener('pagehide', () => {
      sessionStorage.setItem(k, JSON.stringify({ build, from: navigation.currentEntry.id,
        at: Date.now() - 61000, status: 'completed' }));
    }, { once: true });
  }, [key, (await page.evaluate(pageGraph)).build]);
  await stored(page, () => page.reload(), 'stale');
  assert.equal(await page.evaluate(() => window.copiedReceipt), true);
  await changeBuild(page, false);
  await stored(page, () => page.reload(), 'repeat after topic click');
  const graph = await page.evaluate(pageGraph);
  await page.addInitScript(missing => {
    const get = performance.getEntriesByName.bind(performance);
    performance.getEntriesByName = (url, type) => url === location.origin + missing ? [] : get(url, type);
  }, assetPath(graph, chunks(graph)[0]));
  await stored(page, () => page.reload(), 'unavailable');
  if (!base) {
    assert.ok(notes.openings.some(row => row.startup.app.transfer_bytes === 0));
    assert.ok(notes.openings.some(row => row.startup.startup_app.transfer_bytes === 0));
    assert.equal(notes.openings.at(-1).startup.startup_app.transfer_bytes, null);
  }
  assert.deepEqual(notes.errors, []);
  notes.passed = true;
} finally {
  await writeFile(resolve(folder, engine + '.json'), JSON.stringify(notes, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await rm(alternate, { recursive: true });
}
