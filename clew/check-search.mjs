import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, pictures] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('check-search.py', import.meta.url)), fixture, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function run(browser, data, width) {
  const { origin, own, peer, star } = data;
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const viewNames = new Set(['jump_today', 'stars', 'search']);
  const loaded = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/search\.(?:mjs|css)(?:\?|$)/.test(request.url())) loaded.push(new URL(request.url()).pathname);
    if (request.url().endsWith('/api/view') && viewNames.has(request.postDataJSON()?.name)) {
      loaded.push(request.postDataJSON().name);
    }
  });
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('combobox');
  const trigger = page.locator('#clew-search');
  const result = id => dialog.locator('[data-key="' + id + '"]');
  const shot = async state => {
    if (engine === 'webkit' && pictures) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(pictures, 'webkit-' + width + '-' + state + '.png') });
    }
  };
  const active = () => dialog.locator('[aria-selected="true"]').getAttribute('data-key');
  const visibleMessage = id => page.locator('#messages [data-id="' + id + '"]:not([hidden])');
  const url = origin + '/clew/?topic=harbor';
  try {
    await page.goto(url);
    await page.locator('.message-card').first().waitFor();
    assert.deepEqual(loaded, [], 'Search had no cold loads or reads');
    const body = page.locator('#inline-writing-body');
    await body.waitFor();
    await body.fill('A draft for the previous thread');
    await body.press('Home');
    await body.press('ArrowRight');
    const before = await page.evaluate(() => [scrollY, document.activeElement.selectionStart, document.activeElement.value]);
    if (phone) await trigger.tap();
    else await body.press('Meta+Shift+k');
    await result(own).waitFor();
    assert.equal(await active(), own);
    assert.equal(await input.evaluate(node => node === document.activeElement), true);
    for (const asset of ['search.mjs', 'search.css']) assert(loaded.some(path => path.endsWith(asset)));
    assert.equal(loaded.includes('search'), false);
    if (phone) {
      const bounds = await dialog.boundingBox();
      assert.deepEqual([bounds.x, bounds.y, bounds.width, bounds.height], [0, 0, width, 844]);
      for (const control of [trigger, input, dialog.getByRole('button', { name: 'Close' })]) {
        assert((await control.boundingBox()).height >= 44);
      }
    }
    await shot('opened');
    await dialog.getByRole('button', { name: 'worker', exact: true }).waitFor({ timeout: 8000 });
    await dialog.getByRole('button', { name: 'worker', exact: true }).click();
    await result(peer).waitFor();
    await result(star).waitFor({ state: 'detached' });
    await shot('person');
    await input.press('ArrowLeft');
    await result(star).waitFor();
    await input.fill('Needleburrow');
    await result(peer).waitFor();
    await shot('typing');
    await input.fill('seabird chart');
    await result(star).waitFor();
    await input.fill('oak shelf');
    await result('dossier:' + peer).waitFor();
    const held = Promise.withResolvers();
    let reject = false;
    const intercept = async route => {
      const request = route.request().postDataJSON();
      if (request.name === 'search' && request.args.query === 'seabird') await held.promise;
      if (request.name === 'search' && request.args.query === 'island' && reject) {
        reject = false;
        return route.fulfill({ status: 500, json: { error: { code: 'SYNTHETIC' } } });
      }
      await route.continue();
    };
    await page.route(origin + '/api/view', intercept);
    await input.fill('seabird');
    await result(star).waitFor();
    const pick = await active(), top = (await result(star).boundingBox()).y;
    assert.equal(pick, star);
    held.resolve();
    await result('dossier:' + star).waitFor();
    assert.equal(await active(), pick);
    assert.equal((await result(star).boundingBox()).y, top);
    await input.press('ArrowDown');
    assert.equal(await active(), 'dossier:' + star);
    if (!phone) {
      const where = await result(star).boundingBox();
      await page.mouse.move(where.x + 10, where.y + 10);
      await page.mouse.move(where.x + 12, where.y + 12);
      assert.equal(await active(), star);
    }
    reject = true;
    await input.fill('island');
    await dialog.getByText("Some results couldn't load", { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await dialog.getByText("Some results couldn't load", { exact: true }).waitFor({ state: 'hidden' });
    await page.unroute(origin + '/api/view', intercept);
    await input.fill('orchard');
    await result('topic:orchard').waitFor();
    await input.fill('unmatchable quartz xxyq');
    await dialog.getByText('No matches', { exact: true }).waitFor();
    await shot('empty');
    await input.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    if (!phone) {
      assert.deepEqual(await page.evaluate(() =>
        [scrollY, document.activeElement.selectionStart, document.activeElement.value]), before);
    }
    await trigger.click();
    await input.fill('Needleburrow');
    await result(peer).waitFor();
    await result(peer).click();
    await visibleMessage(peer).waitFor().catch(async error => {
      console.error({ origin: page.url(), own, peer, star,
        recent: await page.locator('#messages [data-id]').evaluateAll(nodes => nodes.map(card => [card.dataset.id, card.hidden])),
        status: await page.locator('#reader-status').textContent(), errors });
      throw error;
    });
    assert.equal(await visibleMessage(peer).evaluate(card => card.classList.contains('lit')), true);
    assert.equal(await visibleMessage(peer).getAttribute('data-fold-lines'), null);
    await page.goBack();
    await body.waitFor();
    assert.equal(await body.inputValue(), before[2]);
    if (!phone) {
      await page.locator('#topic-title').click();
      await page.keyboard.press('Meta+k');
      await page.keyboard.press('Enter');
      await visibleMessage(own).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, lazy: true, caret: !phone, keyboard: !phone, person: true,
      longMessage: true, stars: true, topicNameAndThreadWords: true, unfolded: true, empty: true }));
  } finally {
    await page.close();
  }
}

try {
  const { value } = await lines.next();
  assert(value, 'Synthetic Search fixture failed to start');
  const data = JSON.parse(value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try { for (const width of [1440, 390]) await run(browser, data, width); }
    finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await ended;
}
