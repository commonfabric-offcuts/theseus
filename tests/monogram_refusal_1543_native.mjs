// --before requires the mismatch on the original base. With --overlap,
// compare to the first repair, which already reopened the queued drawer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
// In overlap mode, queue another plain press in Black and try to
// deselect the only visible outcome in Paper, before the build answers.
const overlap = process.argv.includes('--overlap');
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outline-rail.mjs', 'soft-monograms.mjs', 'rails.mjs', 'in-place-navigation.mjs', 'rail-drawer.mjs', 'cover-ask.mjs']);
await mkdir(output, { recursive: true });
const browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, overlap, cases: [] };

async function run(width, look) {
  const phone = width === 390, key = width + '-' + look;
  const log = { key, errors: [] };
  report.cases.push(log);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => log.errors.push(e.message));
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py']);
  const { control, exit, errors } = fixtureControl(child);
  const release = Promise.withResolvers(), first = Promise.withResolvers();
  const state = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('aim-next.monograms.'));
    return {
      url: location.href, open: Boolean(document.querySelector('#rail.open')),
      ready: document.body.dataset.ready === 'true', saved: JSON.parse(localStorage.getItem(key)),
      selected: [...document.querySelectorAll('.ol-tile[aria-pressed=true]')].map(n => n.dataset.workspaceId).sort(),
    };
  });
  const shot = async label => {
    await page.mouse.move(width - 1, 1);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await page.screenshot({ path: join(output, key + '-' + label + '.png') });
  };
  try {
    const { origin } = await control({ method: 'ready' });
    await control({ method: 'asks' });
    const url = origin + '/?topic=wide-topic';
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, look);
    await page.goto(url);
    const ready = page.locator('html:not([data-rails-reading]) body[data-ready=true]');
    await ready.waitFor();
    log.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const ask = page.locator('.cover-ask-field:enabled').first();
    await ask.waitFor();
    if (phone) await page.locator('#rail-open').tap();
    const tile = id => page.locator('.ol-tile[data-workspace-id="' + id + '"]');
    const move = () => phone ? tile('short').tap() : tile('short').click();
    await tile('wide').waitFor();
    if (look === 'paper') await tile('w1').click({ modifiers: ['Meta'] });
    const saved = look === 'paper' ? ['wide', 'w1'] : ['wide'];
    log.initial = await state();
    assert.deepEqual(log.initial, { url, open: phone, ready: true, saved, selected: [...saved].sort() });

    // The real move must have closed the drawer and selected the new tree
    // before any writing becomes unsafe. Let the real build check finish last.
    const queued = overlap && look === 'black';
    let reads = 0;
    await page.route('**/api/build', async route => {
      reads++;
      await (queued && reads === 1 ? first : release).promise;
      await route.continue();
    }, { times: queued ? 2 : 1 });
    await Promise.all([page.waitForRequest('**/api/build'), move()]);
    await page.locator('.ol-tile[data-workspace-id=short][aria-pressed=true]').waitFor({ state: 'attached' });
    log.pending = await state();
    assert.deepEqual(log.pending, { url, open: false, ready: false, saved: ['short'], selected: ['short'] });
    if (overlap) {
      if (phone) await page.locator('#rail-open').tap();
      if (queued) {
        await move();
        const next = page.waitForRequest('**/api/build');
        first.resolve();
        await next;
      } else {
        await tile('short').click({ modifiers: ['Meta'] });
        if (phone) await page.locator('#rail-close').tap();
      }
      log.afterPress = await state();
      assert.deepEqual(log.afterPress, log.pending);
    }
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row, ...args) {
        const result = put.call(this, row, ...args);
        if (row?.snapshot?.context?.sourceRef?.kind === 'cover') {
          IDBObjectStore.prototype.put = put;
          this.transaction.abort();
        }
        return result;
      };
    });
    const words = 'Keep this Ask after a late save failure';
    await ask.fill(words);
    const failure = page.getByText('Could not keep this Ask on this device.', { exact: false }).first();
    await failure.waitFor();
    assert.equal(await page.locator('#inline-writing-body').inputValue(), '');
    release.resolve();
    const notice = page.locator('#topic-navigation-status').filter({ hasText: 'Keep this page open' });
    await notice.waitFor({ state: 'attached' });
    await ready.waitFor();
    log.reads = reads;
    assert.equal(reads, queued ? 2 : 1);
    await shot('refused');
    log.refused = await state();
    assert.deepEqual(log.refused, before ? { ...log.pending, ready: true, open: queued && phone } : log.initial);
    assert.equal(await ask.inputValue(), words);
    if (log.refused.open) {
      assert.equal(await page.locator('#main').evaluate(el => el.inert), true);
      assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'true');
      assert.ok(await page.locator('#rail.open :focus').count());
      assert.ok(await notice.isVisible());
      await page.locator('#rail-close').tap();
    }
    await ask.fill(words + ' again');
    await failure.waitFor({ state: 'hidden' });
    if (phone) await page.locator('#rail-open').tap();
    await move();
    await page.waitForURL(next => next.href !== url);
    await ready.waitFor();
    log.retry = await state();
    assert.deepEqual(log.retry, { ...log.pending, ready: true, url: page.url() });
    assert.equal(await page.locator('.ol-outcome[data-workspace-id=short] .ol-name').getAttribute('aria-current'), 'page');
    assert.deepEqual(log.errors, []);
    console.log(key, log.refused, 'retry', page.url());
  } catch (e) {
    log.failure = e.stack;
    await shot('failure').catch(() => {});
    throw e;
  } finally {
    first.resolve();
    release.resolve();
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) await run(width, look);
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
