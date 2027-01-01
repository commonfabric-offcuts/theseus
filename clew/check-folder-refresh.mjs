// Functional checks on a disposable loopback board. No timings or speed verdict.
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

async function exercise(browser, { origin, garden }, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const folder = page.locator('#outline [data-folder="' + garden + '"]');
  const trail = page.locator('#outline [data-topic-id=trail]');
  const more = page.locator('#more-topics'), retry = page.locator('#retry-topics');
  const press = button => phone ? button.tap() : button.click();
  const capture = async name => {
    if (!process.env.CLEW_CAPTURE_DIR) return;
    const path = join(process.env.CLEW_CAPTURE_DIR, [browser.browserType().name(), width, name].join('-') + '.png');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path });
  };
  try {
    await page.addInitScript(() => {
      const send = window.fetch;
      const test = window.checkPress = { blocked: false, refusals: 0, extra: 0, pages: [] };
      window.fetch = async function(url, init) {
        if (String(url).endsWith('/api/view')) {
          const { name, args } = JSON.parse(init.body);
          const priority = new Headers(init.headers).get('X-AIM-Read-Class');
          if (test.blocked && name === 'changes' && args.project && priority === 'foreground') test.extra++;
          if (test.blocked && name === 'changes' && args.project && priority === 'background') {
            test.refusals++;
            return Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503 });
          }
          if (name === 'workspace_topics' && args.workspace_id === 'w' && args.order_scope === 'level') {
            // Use real continuation cursors on a small loopback board.
            if (args.scope === 'root') {
              args.limit = 1;
              init = { ...init, body: JSON.stringify({ ...JSON.parse(init.body), args }) };
            }
            if (args.cursor || args.folder_id) {
              test.pages.push({ priority, cursor: args.cursor, folder: args.folder_id });
              if (test.hold) {
                test.hold = false;
                await new Promise(resolve => { test.release = resolve; });
              }
              if (test.fail) {
                test.fail = false;
                return Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 400 });
              }
            }
          }
        }
        return send.call(this, url, init);
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await more.waitFor({ state: 'attached' });
    if (phone) await press(page.locator('[aria-controls=topic-panel]'));
    await more.waitFor();
    await page.evaluate(() => {
      window.checkPress.blocked = true;
      window.checkPress.hold = true;
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForFunction(() => window.checkPress.refusals);
    const start = Date.now();
    await press(folder);
    await page.waitForFunction(() => !!window.checkPress.release);
    assert.equal(await folder.getAttribute('aria-expanded'), 'true');
    assert.equal(await folder.locator('small').textContent(), 'Loading…');
    await capture('folder');
    await press(folder);
    assert.equal(await folder.getAttribute('aria-expanded'), 'false');
    assert.equal(await folder.getAttribute('aria-busy'), null);
    await page.evaluate(() => { window.checkPress.release(); delete window.checkPress.release; });
    await press(folder);
    await trail.waitFor();
    await press(folder);
    assert.equal(await trail.count(), 0);
    await page.evaluate(() => {
      window.checkPress.hold = window.checkPress.fail = true;
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForFunction(() => window.checkPress.refusals >= 2);
    await press(more);
    await page.waitForFunction(() => !!window.checkPress.release);
    assert.equal(await more.textContent(), 'Loading…');
    assert(await more.isDisabled());
    await capture('more');
    await page.evaluate(() => window.checkPress.release());
    await page.waitForFunction(() => !document.querySelector('#topics-failure').hidden);
    if (phone) await press(page.locator('#topic-panel .panel-back'));
    await press(retry);
    await page.waitForFunction(() => document.querySelector('#topics-failure').hidden);
    const pages = await page.evaluate(() => window.checkPress.pages);
    assert.equal(await page.evaluate(() => window.checkPress.extra), 0);
    assert.deepEqual(pages.map(row => row.priority), Array(4).fill('foreground'));
    assert.deepEqual(pages.slice(0, 2).map(row => row.folder), [garden, garden]);
    assert(pages[2].cursor);
    assert.equal(pages[2].cursor, pages[3].cursor);
    assert(await more.evaluate(button => button.hidden));
    assert(Date.now() - start < 10000, 'presses finished before background recovery');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(Math.max(0, 10000 - (Date.now() - start)));
    assert(await retry.isHidden());
    assert.deepEqual(errors, []);
    return { width, foreground: pages.length, refusals: await page.evaluate(() => window.checkPress.refusals) };
  } finally {
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'outcomes-'));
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
    for (const width of [390,1280]) {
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
