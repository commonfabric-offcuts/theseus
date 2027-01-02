// Exercise native focus and activation in both engines on a loopback board.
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

async function exercise(browser, { origin, garden, nested }, post) {
  const { empty, trees } = await post('folder-keys');
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const folder = id => '#outline [data-folder="' + id + '"]';
  const topic = id => '#outline [data-topic-id="' + id + '"]';
  const nestedMore = '#outline [data-more="' + trees + '"]', more = '#more-topics';
  const cards = '#messages > .message-card';
  const rail = page.locator('#outline > *, #more-topics:visible');
  const focused = async selector => {
    const active = await page.evaluate(() => document.activeElement.outerHTML.slice(0, 140));
    assert(await page.locator(selector).evaluateAll(rows => rows.includes(document.activeElement)),
      'Expected ' + selector + ', got ' + active);
  };
  const press = async (key, selector) => {
    await page.keyboard.press(key);
    if (selector) await focused(selector);
  };
  const capture = async name => {
    assert(await page.evaluate(() => {
      const row = document.activeElement, rect = row.getBoundingClientRect();
      return row.matches(':focus-visible') && getComputedStyle(row).outlineStyle !== 'none' &&
        rect.top >= 0 && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    }), name + ' focus ring');
    if (process.env.CLEW_PICTURES) await page.screenshot({
      path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-1280-' + name + '.png') });
  };
  const hold = () => page.evaluate(() => { window.folderCheck.hold = true; });
  const release = () => page.evaluate(() => window.folderCheck.release());
  const count = () => page.evaluate(() => window.folderCheck.reads);
  async function load(selector, leave = false) {
    const before = await count();
    await hold();
    await page.keyboard.down('Enter');
    await focused(selector);
    await page.locator(selector + '[aria-disabled=true]').waitFor();
    assert.equal(await page.locator(selector).textContent(), 'Loading…');
    assert.equal(await page.locator(selector).evaluate(button => button.disabled), false);
    await page.keyboard.down('Enter');
    await press('Space', selector);
    if (leave) await press('Home', '#outline > :first-child');
    assert.equal(await count(), before + 1);
    await release();
    await page.locator(selector + '[aria-disabled=true]').waitFor({ state: 'detached' });
    // Keep Return down across the response. Neither an enabled button
    // nor a newly focused link should activate until the next press.
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await count(), before + 1);
    assert.equal(await page.locator('#clew').getAttribute('data-topic'), 'notes');
    assert.equal(await page.evaluate(() => window.folderCheck.clicks), 0);
  }
  try {
    // Keep real cursor and response handling. Only the page size and the
    // moment at which a selected manual request goes out are controlled.
    await page.addInitScript(() => {
      const paging = new URLSearchParams(location.search).get('topic') === 'notes';
      const send = window.fetch, check = window.folderCheck = { reads: 0, clicks: 0 };
      document.addEventListener('click', event => {
        if (event.target.closest('#outline a')) check.clicks++;
      }, true);
      window.fetch = async function(url, init) {
        if (String(url).endsWith('/api/view')) {
          const body = JSON.parse(init.body), { name, args } = body;
          if (name === 'workspace_topics' && args.workspace_id === 'w' && args.order_scope === 'level') {
            if (args.selected_topic_id === 'trail' && check.holdHome) {
              check.holdHome = false;
              document.documentElement.dataset.homeHeld = '';
              await new Promise(resolve => { check.release = resolve; });
            }
            if (paging) args.limit = 1;
            init = { ...init, body: JSON.stringify(body) };
            if (args.folder_id || args.cursor) {
              check.reads++;
              if (check.hold) {
                check.hold = false;
                await new Promise(resolve => { check.release = resolve; });
              }
            }
          }
        }
        return send.call(this, url, init);
      };
    });
    // Search reuses the outcome. Its first page describes harbor, and
    // Garden has never been opened. Left can precede the placement read.
    for (const refocus of [false, true]) {
      await page.goto(origin + '/clew/?topic=harbor');
      await page.locator(topic('harbor') + '[aria-current=page]').waitFor();
      await page.locator(folder(garden) + '[aria-expanded=false]').waitFor();
      await page.evaluate(() => { window.folderCheck.holdHome = true; });
      await page.locator('#clew-search').click();
      const search = page.getByRole('dialog', { name: 'Search' });
      await search.getByRole('combobox').fill('trail');
      await search.locator('[data-key="topic:trail"]').click();
      await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.locator(topic('harbor')).focus();
      await press('ArrowRight');
      // The first row may be the control for earlier messages.
      await press('End', cards);
      await press('ArrowLeft', cards);
      await page.locator('html[data-home-held]').waitFor({ state: 'attached' });
      const card = await page.locator(cards + ':focus').elementHandle();
      if (refocus) {
        await page.locator('#inline-writing-body').focus();
        await focused('#inline-writing-body');
        await card.focus();
        await focused(cards);
      }
      await release();
      if (refocus) {
        await page.locator('#topic-path').filter({ hasText: 'Garden' }).waitFor({ state: 'attached' });
        assert(await card.evaluate(node => document.activeElement === node));
        await press('ArrowLeft', folder(garden));
      }
      await page.locator(folder(garden) + ':focus').waitFor();
      await focused(folder(garden) + '[aria-expanded=false]');
      assert.equal(await count(), 0);
      await press('ArrowRight', folder(garden));
      await page.locator(topic('trail') + '[aria-current=page]').waitFor();
      await press('ArrowLeft', folder(garden) + '[aria-expanded=false]');
    }
    await page.goto(origin + '/clew/?topic=notes');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator(more).waitFor();
    await page.locator(cards).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await press('ArrowLeft', folder(garden));
    await capture('closed');
    await hold();
    await press('ArrowRight', folder(garden));
    await page.locator(folder(garden) + '[aria-busy=true]').waitFor();
    await press('ArrowRight', folder(garden));
    assert.equal(await count(), 1);
    await release();
    await page.locator(folder(nested)).waitFor();
    await focused(folder(garden));
    await capture('open');
    await press('ArrowRight', folder(nested));
    await press('ArrowRight', folder(nested));
    await page.locator(topic('notes') + '[aria-current=page]').waitFor();
    await press('ArrowRight', topic('notes'));
    await capture('nested');
    const unread = await post('arrive');
    await page.locator(topic('trail') + '[data-unread="' + unread + '"]').waitFor();
    await focused(topic('notes'));
    await press('ArrowRight', cards);
    await press('ArrowLeft', topic('notes'));
    await press('ArrowLeft', folder(nested));
    await press('ArrowLeft', folder(nested) + '[aria-expanded=false]');
    await press('ArrowLeft', folder(garden));
    await press('ArrowDown', folder(nested));
    await press('ArrowDown', topic('trail'));
    await press('ArrowRight', cards);
    await press('ArrowLeft', folder(nested));
    await press('Enter', folder(nested) + '[aria-expanded=true]');
    await press('Space', folder(nested) + '[aria-expanded=false]');
    await page.locator(folder(empty)).focus();
    await press('ArrowRight', folder(empty) + '[aria-expanded=true]');
    await page.locator(folder(empty) + '[aria-busy]').waitFor({ state: 'detached' });
    await press('ArrowRight', folder(empty));
    await press('ArrowLeft', folder(empty) + '[aria-expanded=false]');
    await page.locator(folder(trees)).focus();
    await press('ArrowRight', folder(trees));
    await page.locator(nestedMore).waitFor();
    const total = await rail.count();
    for (const direction of [1, -1]) {
      await press(direction === 1 ? 'Home' : 'End');
      for (let i = 0; i < total; ++i) {
        if (i) await press(direction === 1 ? 'ArrowDown' : 'ArrowUp');
        const index = direction === 1 ? i : total - 1 - i;
        assert(await rail.nth(index).evaluate(row => row === document.activeElement), 'row ' + index);
      }
    }
    await press('ArrowLeft', '#outline > :first-child');
    await page.locator(nestedMore).focus();
    await press('ArrowLeft', folder(trees));
    await press('ArrowRight');
    const first = await page.evaluate(() => document.activeElement.dataset.topicId);
    assert(['oak', 'elm'].includes(first));
    await press('ArrowDown', nestedMore);
    await load(nestedMore);
    await focused(topic(first === 'oak' ? 'elm' : 'oak'));
    await press('End', more);
    await load(more);
    await focused(more);
    await load(more, true);
    await focused('#outline > :first-child');
    await press('End', more);
    const seen = await rail.evaluateAll(rows => rows.map(row => row.dataset.topicId));
    await load(more);
    assert(await page.locator(more).isHidden());
    const last = await page.evaluate(() => document.activeElement.dataset.topicId);
    assert(last && !seen.includes(last), 'last page hands focus to its new topic');
    assert.deepEqual(errors, []);
    return { width: 1280, rows: total, pages: 4, unread };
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
    const result = await exercise(browser, seed, async command => {
      host.stdin.write(command + "\n");
      return JSON.parse((await lines.next()).value);
    });
    console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), ...result }));
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
