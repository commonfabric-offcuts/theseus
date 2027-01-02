// Functional checks on a disposable loopback board. No timings or speed verdict.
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

async function checkNewTabs(browser, { origin, east }, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const source = origin + '/clew/?topic=orchard';
  const reply = page.locator('#reply[data-journal=ready] textarea');
  const name = page.locator('#topic-name');
  const errors = [], tabs = [];
  page.context().on('weberror', error => errors.push(error.error().message));
  page.context().on('page', tab => tabs.push(tab));
  try {
    await page.goto(source);
    await reply.fill('My reply');
    if (phone) await page.locator('#phone-nav [aria-controls=topic-panel]').tap();
    // Leave a draft in one outcome and select another in the rail.
    await page.locator('[data-outcome=east]').click();
    await page.locator('#outline a[data-topic-id="' + east + '"]').waitFor();
    await page.locator('#new-topic').click();
    await name.fill('My topic');
    for (const kind of ['topic', 'thread']) {
      if (kind === 'thread' && phone) {
        await page.locator('#topic-panel .panel-back').tap();
        await page.locator('#phone-nav [aria-controls=all-threads]').tap();
      }
      const button = page.locator('#new-' + kind);
      for (const method of ['Meta', 'middle']) {
        const count = tabs.length;
        const [tab] = await Promise.all([
          page.context().waitForEvent('page', { timeout: 8000 }),
          button.click(method === 'middle' ? { button: 'middle' } : { modifiers: [method] }),
        ]);
        try {
          tab.setDefaultTimeout(8000);
          const topic = kind === 'topic';
          const field = tab.locator(topic ? '#topic-name' : '#clew[data-new-thread] #reply[data-journal=ready] textarea');
          await tab.locator(topic ? '#topic-name:focus' : '#clew[data-new-thread] textarea:focus').waitFor();
          assert.equal(tab.url(), topic ? origin + '/clew/?outcome=east' : source);
          if (topic) await tab.locator('#outcome-name[data-workspace-id=east]').waitFor();
          assert.equal(await tab.evaluate(() => window.opener === null), true);
          assert.equal(await field.inputValue(), '');
          await tab.keyboard.type('Ready');
          assert.equal(await field.inputValue(), 'Ready');
          if (process.env.CLEW_PICTURES) await tab.screenshot({ path: join(process.env.CLEW_PICTURES,
            [browser.browserType().name(), width, kind, method].join('-') + '.png') });
          // A closed tab's New thread draft can be recovered by the next one.
          await field.fill('');
          assert.equal(tabs.length, count + 1);
          assert.equal(page.url(), source);
          assert.equal(await reply.inputValue(), 'My reply');
          assert.equal(await page.locator('#clew[data-new-thread]').count(), 0);
          if (topic || !phone) {
            assert(await name.isVisible());
            assert.equal(await name.inputValue(), 'My topic');
          }
          assert(await button.isVisible());
        } finally { await tab.close(); }
      }
    }
    assert.equal(tabs.length, 4);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: browser.browserType().name(), width, newTabs: tabs.length, draftsKept: true }));
  } finally { await page.close(); }
}

async function exercise(browser, { origin }, width) {
  const narrow = width < 1200, phone = width === 390, engine = browser.browserType().name();
  const lost = width === 1440 || phone;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  await beforePreload(page);
  page.setDefaultTimeout(8000);
  const calls = [], errors = [];
  const find = css => page.locator(css);
  const press = node => phone ? node.tap() : node.click();
  const button = find('#new-topic'), field = find('#topic-name'), draft = find('#inline-writing-body');
  const ready = id => find('#clew[data-topic="' + id + '"] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  const picture = async state => {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    if (phone) await page.waitForTimeout(350);
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [engine,width,state].join('-') + '.png') });
  };
  const original = 'Keep this reply at ' + width, name = 'Spring planting ' + width;
  page.on('pageerror', error => errors.push(error.message));
  // Keep the actual publish, but hide its result once. The second press
  // must recover the original committed topic, including its identity.
  await page.route('**/api/command', async route => {
    const req = route.request().postDataJSON();
    if (!['opening.save','opening.publish','folder.create'].includes(req.kind)) return route.continue();
    calls.push(req);
    if (req.kind === 'folder.create' && req.args.name.length > 4096) {
      const response = await route.fetch();
      const { status, recorded, error } = await response.json();
      assert.deepEqual([status, recorded, error?.code], ['rejected', false, 'INVALID_ARGUMENT']);
      return route.fulfill({ response });
    }
    if (lost && req.kind === 'opening.publish' && calls.filter(c => c.kind === req.kind).length === 1) {
      const response = await route.fetch();
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      return route.fulfill({ response, json: { ...receipt, result: null } });
    }
    await route.continue();
  });
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await ready('orchard');
    await find('#outline [aria-current]').waitFor({ state: 'attached' });
    await draft.fill(original);
    await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
    if (narrow) {
      assert.equal(await button.isVisible(), false);
      await press(find('#phone-nav [aria-controls=topic-panel]'));
    }
    assert.equal(await button.count(), 1, 'New topic control missing');
    await button.waitFor();
    const rect = await button.boundingBox();
    const search = find('#clew-search');
    if (await search.count()) {
      if (narrow) assert.equal(await find('#phone-nav > #clew-search').count(), 1);
      else {
        const box = await search.boundingBox();
        assert(rect.x + rect.width + 8 <= box.x && rect.y === box.y);
        assert.equal(await find('#new-topic + #clew-search').count(), 1);
      }
    }
    assert(rect.height >= 44 && (!narrow || rect.x + rect.width >= width - 20));
    const y = async css => (await find(css).first().boundingBox()).y;
    const message = await y('.message-card'), list = await y('#outline');
    await picture('rest');
    await press(button);
    assert(await field.evaluate(node => node === document.activeElement));
    assert.equal(await field.getAttribute('placeholder'), 'Topic name');
    assert.equal(await y('.message-card'), message);
    assert(await y('#outline') > list);
    if (!narrow) {
      await page.waitForFunction(() => {
        const row = document.querySelector('#outline [aria-current]').getBoundingClientRect();
        const path = document.getElementById('topic-line').getAttribute('d');
        return path?.includes(' M' + (document.querySelector('#outline [aria-current] span').getBoundingClientRect().right + 9) +
          ' ' + (row.top + row.height / 2) + ' ');
      });
    }
    await picture('field');
    await field.fill('A cancelled topic');
    await field.press('Escape');
    assert(await button.evaluate(node => node === document.activeElement));
    assert.equal(await field.isVisible(), false);
    assert.equal(await draft.inputValue(), original);
    assert.equal(calls.length, 0);
    assert(!await page.evaluate(() => performance.getEntriesByType('resource').some(x => x.name.endsWith('/create.mjs'))));
    await press(button);
    await press(find('#topic-form label').last());
    assert.equal(await field.getAttribute('placeholder'), 'Folder name');
    const tooLong = 'a'.repeat(4097);
    await field.fill(tooLong);
    await field.press('Enter');
    await find('#topic-form button').filter({ hasText: 'Retry' }).waitFor();
    assert.equal(await field.inputValue(), tooLong);
    assert(await field.isEditable());
    assert.equal(calls.shift().kind, 'folder.create');
    const folder = 'New beds ' + width;
    await field.fill(folder);
    await press(find('#topic-form button'));
    await find('#outline [data-folder]').filter({ hasText: folder }).waitFor();
    assert.equal(await draft.inputValue(), original);
    await press(find('[data-outcome=east]'));
    await find('#outcome-name').filter({ hasText: 'East pier' }).waitFor();
    await press(button);
    await field.fill(name);
    await field.press('Enter');
    if (lost) {
      await page.keyboard.press('Enter');
      await find('#topic-form button').filter({ hasText: 'Retry' }).waitFor();
      assert.equal(await field.inputValue(), name);
      assert.equal(await draft.inputValue(), original);
      await picture('retry');
      await field.press('Escape');
      await press(button);
      assert.equal(await field.inputValue(), name);
      await press(find('#topic-form button'));
    }
    await find('#clew[data-new-thread] #reply[data-journal=ready]').waitFor();
    const save = calls[1];
    assert.equal(save.args.workspace_id, 'east');
    assert.equal(save.args.body, '');
    await ready(save.args.topic_id);
    assert.deepEqual(calls.slice(0, 3).map(c => c.kind), ['folder.create','opening.save','opening.publish']);
    if (lost) assert.deepEqual(calls[2], calls[3]);
    assert.equal(calls.length, lost ? 4 : 3);
    assert.equal(await find('#topic-title').innerText(), name);
    assert.equal(await find('#reader-status').innerText(), 'Nothing here yet');
    assert(await find('#new-thread-title').isVisible());
    assert.equal(await draft.inputValue(), '');
    assert(await draft.evaluate(node => node === document.activeElement));
    await find('#outline a[aria-current]').filter({ hasText: name }).waitFor({ state:'attached' });
    assert.equal(await find('#outline a').filter({ hasText: name }).count(), 1);
    if (narrow) assert.equal(await button.isVisible(), false);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await picture('empty');
    await page.goBack();
    await ready('orchard');
    assert.equal(await draft.inputValue(), original);
    assert.deepEqual(errors, []);
    return { width, rect, topic: name, kept: true, commands: calls.map(c => c.kind) };
  } catch (error) {
    await picture('failed');
    console.error({ width, errors, commands: calls.map(c => c.kind), feedback: await find('#topic-form').allTextContents() });
    throw error;
  } finally {
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'new-topic-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-outcomes.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1440, 390]) await checkNewTabs(browser, seed, width);
    for (const width of [1440,390,1200,1199]) {
      const result = await exercise(browser, seed, width);
      console.log(JSON.stringify({ engine:engine.name(), version:browser.version(), ...result }));
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
