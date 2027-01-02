import { beforePreload } from './check-cold.mjs';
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
  const { origin, own, peer, star, later, other, instance } = data;
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme: 'dark' });
  await beforePreload(page);
  page.setDefaultTimeout(8000);
  const viewNames = new Set(['jump_today', 'stars', 'search']);
  const loaded = [], errors = [], sourceReads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/search\.(?:mjs|css)(?:\?|$)/.test(request.url())) loaded.push(new URL(request.url()).pathname);
    if (!request.url().endsWith('/api/view')) return;
    const view = request.postDataJSON();
    if (viewNames.has(view?.name)) loaded.push(view.name);
    if (view?.name === 'source') sourceReads.push([view.args.source_ref.id, request.headers()['x-aim-read-class']]);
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
    await body.evaluate(node => { node.focus(); node.setSelectionRange(2, 6); });
    const caret = () => page.evaluate(() => [scrollY, document.activeElement.id, document.activeElement.selectionStart,
      document.activeElement.selectionEnd, document.activeElement.value]);
    const before = await caret();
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
    assert.equal(await result(own).locator('.clew-search-byline span').first().textContent(), 'orchard');
    const pickedPerson = dialog.getByRole('button', { name: 'worker', exact: true });
    assert.equal(await pickedPerson.evaluate(node => getComputedStyle(node).outlineStyle), 'none');
    assert.equal(await pickedPerson.evaluate(node => getComputedStyle(node).fontWeight), '700');
    await shot('person');
    if (!phone) {
      await input.press('ArrowUp');
      assert.equal(await dialog.locator('.clew-search-person:focus-visible').count(), 1);
      await page.keyboard.press('ArrowDown');
      assert.equal(await input.evaluate(node => node === document.activeElement), true);
    }
    await input.press('ArrowLeft');
    await result(star).waitFor();
    const requestCount = loaded.length;
    await input.fill('Needleburrow');
    await result(peer).waitFor();
    const peerTop = (await result(peer).boundingBox()).y;
    await result(later).locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    const matchedThread = result('dossier:' + peer);
    await matchedThread.locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    await result(peer).locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    assert.equal((await result(peer).boundingBox()).y, peerTop);
    assert(sourceReads.length >= 1 && sourceReads.length <= 2);
    assert(sourceReads.every(([, readClass]) => readClass === 'background'));
    const lateMatchSourceReads = sourceReads.length;
    const lateMatchReads = loaded.length - requestCount + lateMatchSourceReads;
    const topicLabel = matchedThread.locator('.clew-search-name-label');
    assert.equal(await topicLabel.textContent(), 'Oak shelves');
    assert.equal(await topicLabel.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await matchedThread.locator('.clew-search-name-line').evaluate(node =>
      node.getBoundingClientRect().height < 30 && node.scrollWidth <= node.clientWidth), true);
    for (const words of [result(peer).locator('.clew-search-excerpt'), result(later).locator('.clew-search-excerpt'),
      matchedThread.locator('.clew-search-name-excerpt')]) {
      assert(!/\s{2,}/.test(await words.textContent()));
    }
    await shot('typing');
    await input.fill('Quayside wagers');
    await result('dossier:' + other).locator('.clew-search-name-label').getByText(/^Other workshop \//).waitFor();
    await input.fill('seabird chart');
    await result(star).waitFor();
    await input.fill('oak shelves');
    await result(peer).locator('strong.clew-search-match').getByText('Oak shelves', { exact: true }).waitFor();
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
    const unnamed = result('dossier:' + star);
    await unnamed.waitFor();
    assert.equal(await unnamed.locator('.clew-search-name-label').textContent(), 'harbor');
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
    assert.deepEqual(await caret(), before);
    await page.evaluate(([instance, peer]) => {
      sessionStorage.setItem(JSON.stringify(['clew-fold', instance, 'reader', 'trail']), JSON.stringify([[peer, true]]));
    }, [instance, peer]);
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
    await page.locator('#reply textarea').waitFor();
    assert.equal(await visibleMessage(peer).getAttribute('data-fold-lines'), null);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    assert.equal(await visibleMessage(peer).getAttribute('data-fold-lines'), null);
    assert.equal(await page.evaluate(instance => JSON.parse(sessionStorage.getItem(
      JSON.stringify(['clew-fold', instance, 'reader', 'trail'])))[0][1], instance), true);
    await page.goBack();
    await body.waitFor();
    assert.equal(await body.inputValue(), before[4]);
    if (!phone) {
      await page.locator('#topic-title').click();
      await page.keyboard.press('Meta+k');
      await page.keyboard.press('Enter');
      await visibleMessage(own).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, lazy: true, caret: true, keyboard: !phone, person: true, lateMatchReads, lateMatchSourceReads,
      longMessage: true, stars: true, topicNameAndThreadWords: true, unfolded: true, empty: true }));
  } finally {
    await page.close();
  }
}

async function checkNarrowShortcuts(browser, origin, width) {
  for (const [tab, panel] of [['.open-team', '#team-list'], ['[data-knowledge]', '#knowledge']]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(8000);
    try {
      await page.goto(origin + '/clew/?topic=harbor');
      await page.locator('#messages .message-card:not([hidden])').first().waitFor();
      await page.locator(tab).click();
      const trigger = page.locator(panel + ' .clew-phone-nav button[aria-haspopup="dialog"]');
      await trigger.waitFor();
      await page.evaluate(() => document.activeElement.blur());
      assert(await page.evaluate(() => document.activeElement === document.body));
      await page.keyboard.press('Meta+k');
      const dialog = page.getByRole('dialog', { name: 'Search' });
      const input = dialog.getByRole('combobox');
      await input.waitFor();
      assert(await input.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert(await trigger.evaluate(node => node === document.activeElement));
      console.log(JSON.stringify({ engine: browser.browserType().name(), width, panel, keyboard: true, escape: true }));
    } finally {
      await page.close();
    }
  }
}

try {
  const { value } = await lines.next();
  assert(value, 'Synthetic Search fixture failed to start');
  const data = JSON.parse(value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) await run(browser, data, width);
      for (const width of [390, 1024]) await checkNarrowShortcuts(browser, data.origin, width);
    }
    finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await ended;
}
