// Run from the source under test. Arguments are an output folder, chromium
// or webkit, and optionally --control when serving the earlier checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [folder, engine] = process.argv.slice(2), base = process.argv.includes('--control');
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(folder, { recursive: true });
const alternate = await mkdtemp(resolve(folder, 'alternate-'));
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(child);
const notes = { engine, base, openings: [], errors: [], hints: [] };
const key = 'aim-next.startup-prefetch.v1';
const chunks = ['hot', 0, 1, 2, 3, 4, 5, 6, 7].map(id => 'startup-app-' + id + '.mjs');
let browser, facts;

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
  const raw = await page.evaluate(build => {
    const dir = location.origin + '/b/' + build + '/';
    const urls = Array.from(document.head.querySelectorAll('script[type="module"][src], link[rel="modulepreload"][href]'),
      node => node.src || node.href).filter(url => url.startsWith(dir));
    const dependencies = {};
    for (const url of urls) {
      const item = performance.getEntriesByName(url, 'resource')[0];
      dependencies[url.slice(dir.length)] = { transfer_bytes: item?.transferSize ?? null,
        encoded_bytes: item?.encodedBodySize ?? null, response_end_ms: item?.responseEnd ?? null };
    }
    return dependencies;
  }, saved.build);
  notes.openings.push({ label, build: saved.build, startup: saved.startup, raw, id: saved.id });
  console.log(label, saved.build, JSON.stringify(saved.startup ?? null));
  if (base) return assert.ok(!('startup' in saved));
  const startup = saved.startup;
  assert.equal(startup.build, saved.build);
  assert.equal(startup.prefetch, expected, label);
  assert.deepEqual(startup.app, raw['app.mjs']);
  const parts = chunks.map(name => raw[name]);
  const combined = (field, reduce) => parts.some(item => item[field] === null) ? null :
    parts.map(item => item[field]).reduce(reduce);
  assert.deepEqual(startup.startup_app, {
    transfer_bytes: combined('transfer_bytes', (a, b) => a + b),
    encoded_bytes: combined('encoded_bytes', (a, b) => a + b),
    response_end_ms: combined('response_end_ms', (a, b) => Math.max(a, b)),
  });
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
  const hints = await page.evaluate(async ({ build, reload }) => {
    testShell.confirmBuild(build);
    await testShell.prefetchBuild(build);
    if (reload) testShell.page.updated(() => testShell.leave());
    return Array.from(document.head.querySelectorAll('link[rel=modulepreload]'), e => new URL(e.href).pathname)
      .filter(path => path.startsWith('/b/' + build + '/'));
  }, { build, reload });
  notes.hints.push(hints);
  for (const file of ['app.mjs', ...(base ? ['startup-app.mjs'] : chunks)])
    assert.equal(hints.filter(path => path.endsWith('/' + file)).length, 1);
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
  await appendFile(resolve(alternate, 'aim.css'), '\n/* New immutable build for the navigation check. */\n');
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
  await changeBuild(page, true);
  await stored(page, () => page.reload(), 'repeat');
  const other = await context.newPage();
  await stored(other, () => other.goto(url), 'second tab');
  await other.close();
  await page.bringToFront();
  await page.evaluate(k => {
    const build = document.querySelector('script[type=module][src]').src.split('/b/')[1].split('/')[0];
    sessionStorage.setItem(k, JSON.stringify({ build, from: navigation.currentEntry.id, at: Date.now(), status: 'completed' }));
  }, key);
  const [copy] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.open('about:blank'); })]);
  await stored(copy, () => copy.goto(url), 'opener copy');
  assert.equal(await copy.evaluate(() => window.copiedReceipt), true);
  await copy.close();
  await page.bringToFront();
  // A restored source can still contain an observation the destination never read.
  await stored(page, () => page.reload(), 'unconsumed');
  assert.equal(await page.evaluate(() => window.copiedReceipt), base);
  await page.evaluate(k => {
    const build = document.querySelector('script[type=module][src]').src.split('/b/')[1].split('/')[0];
    // Seed after the real departure handler so the incoming reader sees a stale record.
    window.addEventListener('pagehide', () => {
      sessionStorage.setItem(k, JSON.stringify({ build, from: navigation.currentEntry.id,
        at: Date.now() - 61000, status: 'completed' }));
    }, { once: true });
  }, key);
  await stored(page, () => page.reload(), 'stale');
  assert.equal(await page.evaluate(() => window.copiedReceipt), true);
  await changeBuild(page, false);
  await stored(page, () => page.reload(), 'repeat after topic click');
  await page.addInitScript(() => {
    const get = performance.getEntriesByName.bind(performance);
    performance.getEntriesByName = (url, type) => url.endsWith('/startup-app-5.mjs') ? [] : get(url, type);
  });
  await stored(page, () => page.reload(), 'unavailable');
  if (!base) {
    assert.ok(notes.openings.some(row => row.startup.app.transfer_bytes === 0));
    assert.ok(notes.openings.some(row => row.startup.startup_app.transfer_bytes === 0));
    assert.equal(notes.openings.at(-1).startup.startup_app.transfer_bytes, null);
  }
  if (!base) {
    // Any facade can be the first import. Test every initial evaluation
    // order in a fresh document, without an already initialized app graph.
    const prefix = facts.origin + '/b/' + notes.openings.at(-1).build + '/';
    const probe = await context.newPage();
    await probe.route(facts.origin + '/chunk-probe', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    notes.firstImports = [];
    for (const name of chunks) {
      await probe.goto(facts.origin + '/chunk-probe');
      await probe.evaluate(async url => { await import(url); }, prefix + name);
      notes.firstImports.push(name);
    }
    await probe.close();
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
