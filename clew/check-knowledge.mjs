// Exercise the actual bundle, loopback reads and writes. Replace one receipt
// after commit so a second operation would create a duplicate.
import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(browser, width, { origin, instance, message }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  await beforePreload(page);
  page.setDefaultTimeout(8000);
  const errors = [], assets = [], reads = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('.mjs') || path.endsWith('.css')) assets.push(path);
    if (path === '/api/view') reads.push(request.postDataJSON().name);
  });
  const panel = page.locator('#knowledge');
  const forYou = page.locator('#for-you');
  const badge = async () => {
    await page.locator('#for-you[data-waiting]').waitFor();
    assert.equal((await page.locator('#for-you-waiting').textContent()).trim(), '1');
    return forYou.boundingBox();
  };
  const press = name => panel.getByRole('button', { name, exact: true }).click();
  const draft = page.locator('#reply[data-journal=ready] textarea');
  const tab = page.locator('#topic-views [data-knowledge]');
  const query = panel.getByRole('searchbox');
  const capture = async state => {
    if (process.env.CLEW_CAPTURE_DIR && browser.browserType().name() === 'webkit') {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(process.env.CLEW_CAPTURE_DIR, 'webkit-' + width + '-' + state + '.png') });
    }
  };
  const row = panel.locator('.wkr').filter({ hasText: 'North fence' });
  const back = async () => {
    await page.goBack();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), 'Save this reply.');
  };
  try {
    await page.route(origin + '/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind !== 'memory.create') return route.continue();
      writes.push(command);
      if (command.args.title === 'Unsaved page') {
        // Neither attempt reaches the board. Lose the first receipt, then
        // return a confirmed refusal for the same operation.
        return route.fulfill({ json: { ...command, recorded: true, status: 'rejected',
          operation_id: writes.length === 3 ? 'unrelated' : command.operation_id,
          error: { code: 'INVALID_ARGUMENT', message: 'Choose a different title.' } } });
      }
      if (writes.length !== 1) return route.continue();
      const response = await route.fetch();
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      await route.fulfill({ response, json: { ...receipt, operation_id: 'unrelated' } });
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await draft.fill('Save this reply.');
    assert.equal(await tab.count(), 1, 'Missing Knowledge tab');
    const positions = () => page.locator('.topic-tabs').evaluate(nav => [...nav.children].map(el => {
      const rect = el.getBoundingClientRect();
      return [Math.round(rect.left), Math.round(rect.width)];
    }));
    await page.evaluate(() => document.fonts.ready);
    const feedTabs = await positions();
    assert(!reads.some(name => /^(knowledge_|memory_items|topic_links|topic_files|workspace_links)/.test(name)));
    assert(!assets.some(path => /\/knowledge\./.test(path)));
    // Deliver the link while the form is hiding the list. No later input
    // or network event should be needed to reveal it after dismissal.
    const links = Promise.withResolvers();
    await page.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name !== 'topic_links') return route.continue();
      await links.promise;
      await route.continue();
    });
    await tab.click();
    await row.waitFor();
    assert.match(await row.innerText(), /40%/);
    assert.deepEqual(await positions(), feedTabs, 'Knowledge moved the shared tabs');
    const home = await badge();
    await panel.getByText('Loading links…', { exact: true }).waitFor();
    await press('New page');
    assert(await forYou.isHidden(), 'For you covers the page form');
    const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
      response.request().postDataJSON().name === 'topic_links');
    links.resolve();
    await (await read).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await press('Cancel');
    await panel.locator('.kl a[href="https://example.org/preview/garden"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'New page');
    assert.deepEqual(await badge(), home);
    await capture('cancel');
    const titleTop = await panel.locator('h1').evaluate(el => el.getBoundingClientRect().top);
    const scrolled = await panel.evaluate(el => { el.scrollTop = 400; return el.scrollTop; });
    if (scrolled > 0) assert.equal(await panel.locator('h1').evaluate(el => el.getBoundingClientRect().top), titleTop);
    await panel.evaluate(el => { el.scrollTop = 0; });
    await query.fill('cRoCuSeS');
    await panel.locator('.kp a').waitFor();
    assert.equal(await row.count(), 0);
    await query.fill('Unknown search');
    await panel.getByText('Nothing here matches.', { exact: true }).waitFor();
    await query.fill('check the posts');
    await row.click();
    assert.equal(await panel.locator('button.wkf time').count(), 2);
    // A short phone viewport puts the waiting count directly over Cancel.
    const ask = panel.locator('[data-key=add-Ask]');
    await ask.click();
    const cancel = panel.getByRole('button', { name: 'Cancel', exact: true });
    await cancel.waitFor();
    assert(await forYou.isHidden(), 'For you covers the Ask form');
    await capture('ask');
    if (phone) {
      await page.setViewportSize({ width, height: 500 });
      await capture('ask-short');
      assert(await forYou.isHidden(), 'For you covers Cancel in a short viewport');
      const { x, y, width: w, height: h } = await cancel.boundingBox();
      assert(x >= 0 && x + w <= width && y >= 0 && y + h <= 500, 'Cancel is outside the viewport');
      await page.touchscreen.tap(x + w / 2, y + h / 2);
      await ask.waitFor();
      await page.setViewportSize({ width, height: 844 });
    } else await cancel.click();
    assert.deepEqual(await badge(), home);
    await capture('ask-cancel');
    await panel.locator('[data-key=add-Fact]').click();
    assert(await forYou.isHidden(), 'For you covers the fact form');
    await page.keyboard.press('Escape');
    assert.deepEqual(await badge(), home);
    const stamp = panel.locator('button.wkf time').first();
    assert.equal(await stamp.innerText(), 'Today');
    const leftOfField = await stamp.evaluate(el => el.getBoundingClientRect().left <
      el.parentElement.querySelector('span').getBoundingClientRect().left);
    assert.equal(leftOfField, !phone);
    await press('‹ Orchard work');
    assert.equal(await query.inputValue(), 'check the posts');
    await back();

    await tab.click();
    await press('New page');
    await panel.locator('[name=title]').fill('Spare lumber');
    await panel.locator('[name=body]').fill('In the shed.');
    await press('Save');
    await panel.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    await press('Back');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Check earlier change');
    const check = panel.getByRole('button', { name: 'Check earlier change', exact: true });
    const warning = 'Your last change may not have saved.';
    assert.equal(await check.evaluate(el => document.getElementById(el.getAttribute('aria-describedby'))?.textContent),
      warning);
    const bounds = await check.evaluate(el => {
      const words = document.getElementById(el.getAttribute('aria-describedby'));
      return { top: words.offsetTop, action: el.offsetTop, color: getComputedStyle(words).color,
        caption: getComputedStyle(document.querySelector('.wks')).color };
    });
    assert.equal(bounds.color, bounds.caption);
    if (!phone) assert(Math.abs(bounds.action - bounds.top) < 10);
    await capture('check');
    await press('Check earlier change');
    assert(await forYou.isHidden(), 'For you covers Retry');
    await back();
    await tab.click();
    assert.deepEqual(await badge(), home);
    await press('Check earlier change');
    await press('Retry');
    await panel.locator('.kp a').filter({ hasText: 'Spare lumber' }).waitFor();
    assert.deepEqual(await badge(), home);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], writes[0]);
    assert.equal(await check.count(), 0);
    assert.equal(await panel.getByText(warning, { exact: true }).count(), 0);
    await press('New page');
    const words = '  Keep this line.\nAnd this one.  ';
    await panel.locator('[name=title]').fill('Unsaved page');
    await panel.locator('[name=body]').fill(words);
    await press('Save');
    await press('Back');
    await check.click();
    await press('Retry');
    await panel.getByText('Choose a different title.', { exact: true }).waitFor();
    assert.deepEqual(writes[3], writes[2]);
    assert.equal(await panel.locator('[name=title]').inputValue(), 'Unsaved page');
    assert.equal(await panel.locator('[name=body]').inputValue(), words);
    assert(await panel.locator('[name=body]').isEditable());
    await press('Cancel');
    assert.equal(await check.count(), 0);
    assert.equal(await panel.getByText(warning, { exact: true }).count(), 0);
    await row.click();
    await panel.locator('button.wkf').filter({ hasText: 'Check the posts' }).click();
    await page.waitForURL(url => url.searchParams.get('message') === message);
    await page.locator('.message-card[data-id="' + message + '"]').waitFor();
    await panel.waitFor({ state: 'hidden' });
    assert.match(await page.locator('meta[name=viewport]').getAttribute('content'), /(?:^|,)\s*viewport-fit=cover(?:,|$)/);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: browser.browserType().name(), width, source: message, saved: 1 }));
  } finally { await page.close(); }
}

const directory = await mkdtemp(join(scratch, 'knowledge-'));
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-knowledge.py', import.meta.url)),
  fixture, checkout, directory], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
try {
  let fresh = false;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) {
        if (fresh) host.stdin.write('fresh\n');
        fresh = true;
        await exercise(browser, width, JSON.parse((await lines.next()).value));
      }
    } finally { await browser.close(); }
  }
} finally {
  if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
  const [code] = await exited;
  assert.equal(code, 0);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
