// Run from each checkout with OUT chromium|webkit [--before]. The two tabs
// share a real browser context and origin. Only the server data is synthetic.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['soft-monograms.mjs', 'outline-rail.mjs', 'rails.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, cases: [], errors: [] };

async function run(width, look) {
  const phone = width === 390, name = width + '-' + look, log = { name, states: {} };
  report.cases.push(log);
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py']);
  const { control, exit, errors } = fixtureControl(child);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  context.setDefaultTimeout(8000);
  context.on('page', page => page.on('pageerror', error => report.errors.push(error.message)));
  await context.addInitScript(look => {
    if (!location.protocol.startsWith('http')) return;
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-one-outcome', 'on');
  }, look);
  const a = await context.newPage(), b = await context.newPage();
  const tile = (page, id) => page.locator('.ol-tile[data-workspace-id="' + id + '"]');
  const tap = el => phone ? el.tap() : el.click();
  const loaded = page => page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
  async function ready(page) {
    await loaded(page);
    if (phone && !await page.locator('#rail.open').count()) await tap(page.locator('#rail-open'));
    await tile(page, 'w1').waitFor();
  }
  async function choose(page, id) {
    const old = page.url();
    await tap(tile(page, id));
    await page.waitForURL(url => url.href !== old);
    await ready(page);
  }
  async function check(page, step, ids, device, home = false) {
    const state = log.states[step] = await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.startsWith('aim-next.monograms.'));
      const read = store => JSON.parse(store.getItem(key))?.sort();
      return { url: location.href, navigation: performance.getEntriesByType('navigation')[0]?.type,
        tab: read(sessionStorage), device: read(localStorage),
        shown: [...document.querySelectorAll('.ol-tile[aria-pressed=true]')].map(n => n.dataset.workspaceId).sort() };
    });
    await page.screenshot({ path: join(out, name + '-' + step + '.png') });
    if (!home) assert.deepEqual(state.shown, ids, step);
    if (!before) assert.deepEqual(state.tab, ids, step + ' in the tab');
    assert.deepEqual(state.device, device, step + ' on the device');
  }
  try {
    const { origin } = await control({ method: 'ready' });
    await a.goto(origin + '/?topic=t1');
    await ready(a);
    log.served = await verifyPencilBuild(a, build);
    assert.equal(await a.locator('html').getAttribute('data-look'), look);
    await check(a, 'first', ['w1'], ['w1']);
    await b.goto(origin + '/?topic=wide-topic');
    await ready(b);
    if (!before) await check(b, 'linked', ['wide'], ['wide']);
    await choose(b, 'short');
    await check(b, 'second', ['short'], ['short']);
    await a.reload();
    await ready(a);
    // The control shows B's selection in A after reloading A.
    await check(a, 'reload', [before ? 'short' : 'w1'], ['short']);
    if (before) return;

    const stack = ['w1', 'wide'];
    await tile(a, 'wide').click({ modifiers: ['Meta'] });
    await check(a, 'stack', stack, stack);
    const home = await context.newPage();
    await home.goto(origin + '/');
    await loaded(home);
    await check(home, 'home', stack, stack, true);
    await choose(b, 'legacy');
    await check(home, 'home-kept', stack, ['legacy'], true);
    await a.reload();
    await ready(a);
    await check(a, 'stack-reload', stack, ['legacy']);
    await check(b, 'unmoved', ['legacy'], ['legacy']);

    // An opener gives the new tab a copy of A's session storage. A link
    // to one topic must still start with just that topic's outcome.
    const link = a.locator('.ol-outcome[data-workspace-id=wide] a[data-topic-id=wide-topic]').first();
    await link.waitFor({ state: 'attached' });
    const popup = a.waitForEvent('popup');
    await link.evaluate(anchor => { window.open(anchor.href, '_blank'); });
    const linked = await popup;
    await ready(linked);
    await check(linked, 'opened', ['wide'], ['wide']);
    await linked.close();
    await a.goto('about:blank');
    await choose(b, 'short');
    await a.goBack();
    await ready(a);
    await check(a, 'history', stack, ['short']);
    await check(b, 'independent', ['short'], ['short']);
  } catch (error) {
    log.error = String(error);
    for (const [i, page] of context.pages().entries()) {
      await page.screenshot({ path: join(out, name + '-failure-' + i + '.png') }).catch(() => {});
    }
    throw error;
  } finally {
    await context.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) await run(width, look);
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
