// Real Notebook revisions on an isolated board. Keep the original tab and its writer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const current = '?topic=orchard&page=n-orchard', first = current + '&revision=1';
const harvest = '?workspace=w&page=n-harvest';

async function exercise(browser, width, { origin, message, trail, image, wiki, edited }) {
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  const start = origin + '/clew/?topic=orchard&message=' + message;
  const draft = 'I’ll bring a spade at ' + width + '.';
  const field = page.locator('#reply textarea');
  const card = page.locator('.message-card[data-id="' + message + '"]');
  const words = card.locator('.message-words');
  const capture = async (tab, name) => {
    if (CLEW_CAPTURE_DIR && width !== 1440) {
      await tab.evaluate(() => document.fonts.ready);
      await tab.screenshot({ path: join(CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png') });
    }
  };
  async function checkPage(tab, query) {
    await tab.waitForURL(origin + '/' + query, { timeout: 8000 });
    if (query === image) {
      await tab.locator('#image-page img[alt="Orchard.png"]').waitFor({ timeout: 8000 });
    } else if (query === wiki) {
      await tab.locator('#topic-knowledge .wiki-page-title').filter({ hasText: 'Orchard work' }).waitFor({ timeout: 8000 });
    } else {
      const text = query === harvest ? 'Pick the fruit.' : query === first ? 'Plant pears by the gate.' : 'Plant plums by the shed.';
      await tab.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 8000 });
    }
    assert.equal(await tab.evaluate(() => window.opener === null), true);
  }
  async function open(host, title, query, method) {
    const anchor = host.getByRole('link', { name: title, exact: true });
    await anchor.waitFor();
    assert.deepEqual(await anchor.evaluate(a => [a.href, a.target, a.relList.contains('noopener')]),
      [origin + '/' + query, '_blank', true], title);
    const original = page.url();
    const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 8000 }),
      phone ? anchor.tap() : method === 'keyboard' ? anchor.press('Enter') : anchor.click()]);
    try {
      await checkPage(tab, query);
      if (method === 'keyboard') await capture(tab, 'notebook');
    } catch (error) {
      console.error('Target', tab.url(), (await tab.locator('body').innerText()).slice(-550));
      throw error;
    } finally { await tab.close(); }
    assert.equal(page.url(), original);
    assert(await anchor.isVisible());
  }
  try {
    await visits.goto(start);
    await field.fill(draft);
    await field.press('Escape');
    await words.waitFor();
    const original = await field.elementHandle();
    await capture(page, 'thread');
    await open(page.locator('#thread-cover'), 'orchard plan', first, 'keyboard');
    const section = page.locator('#thread-cover').getByRole('tab', { name: 'What' });
    await section.click();
    const panel = page.locator('#thread-cover [role=tabpanel]');
    await open(panel, 'updated plan', current);
    await open(panel, 'harvest', harvest);
    await section.click();
    await open(words, 'Original plan', first);
    await open(words, 'Original plan', first);
    await open(words, 'today’s plan', current);
    await open(words, 'wiki', wiki);
    await open(words, 'photo', image);
    await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    await page.locator('[role=menu] [data-command=reader]').click();
    const reader = page.locator('dialog.room[open]');
    await reader.locator('textarea').waitFor();
    const body = reader.locator('.room-words');
    await open(body, 'Original plan', first);
    await body.evaluate(node => getSelection().selectAllChildren(node));
    await reader.locator('.room-quote').waitFor();
    assert.match(await page.evaluate(() => getSelection().toString()), /Original plan, today’s plan, wiki, photo/);
    await page.evaluate(() => getSelection().removeAllRanges());
    await reader.locator('.room-back').click();
    await reader.waitFor({ state: 'hidden' });
    await page.locator('[data-pins="large"]:visible').first().click();
    const details = id => page.locator('.pins-grid .pins-card[data-pin*="' + id + '"] .pins-details');
    const pin = details(message);
    await open(pin, 'Original plan', first);
    const changed = details(edited);
    const mark = changed.locator('button.message-edited');
    for (const expanded of [true, false]) {
      await mark.click();
      assert.equal(await mark.getAttribute('aria-expanded'), String(expanded));
      await open(changed, 'earlier plan', first);
    }
    assert(await original.evaluate(el => el.isConnected));
    assert.equal(await original.inputValue(), draft);
    await page.keyboard.press('Escape');
    await pin.waitFor({ state: 'hidden' });
    for (const [name, suffix] of [['the trail', ''], ['its report', '&message=' + trail]]) {
      if (suffix) {
        await visits.goto(start);
      }
      const link = words.getByRole('link', { name });
      const destination = origin + '/clew/?topic=trail' + suffix;
      assert.deepEqual(await link.evaluate(a => [a.href, a.target]), [destination, '']);
      await link.focus();
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await page.waitForLoadState('networkidle');
      await (phone ? link.tap() : link.click());
      await page.waitForURL(destination);
      await page.locator('#clew[data-topic="trail"] .message-card').first().waitFor();
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(page.context().pages().length, 1);
    }
    assert.deepEqual(visits.failures(), []);
    console.log(engine, width, 'cover, message, Reader, pin, current page, wiki, photo, draft and Clew navigation passed');
  } catch (error) {
    console.error(engine, width, page.url(), (await page.locator('body').innerText()).slice(-550), visits.failures());
    console.error(visits.trace().navigations, visits.trace().requests.slice(-12));
    throw error;
  } finally { await page.close(); }

  for (const query of [first, current, harvest, wiki, image]) {
    const tab = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
    try {
      const reads = [];
      let redirected = false;
      tab.on('request', request => {
        if (request.isNavigationRequest() && request.url() === origin + '/' + query) redirected = true;
        if (!redirected && request.url().startsWith(origin + '/api/')) reads.push(request.url());
      });
      await tab.goto(origin + '/clew/' + query, { waitUntil: 'commit' });
      await checkPage(tab, query);
      assert(redirected);
      assert.deepEqual(reads, []);
    } finally { await tab.close(); }
  }
  console.log(engine, width, 'direct links passed');
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'notebook-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-notebook-links.py', import.meta.url)),
    fixture, checkout, directory], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const facts = JSON.parse((await lines.next()).value);
    assert.match(facts.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(facts.instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1440, 390, 1280]) await exercise(browser, width, facts);
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
