// Native keyboard checks against a disposable board. The optional checkout
// lets the same driver demonstrate the missing behavior on its parent.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function check(browser, origin, width) {
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2,
    viewport: { width, height: width === 390 ? 844 : 900 } });
  page.setDefaultTimeout(8000);
  const errors = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === origin + '/api/view') reads.push(request.postDataJSON());
  });
  const topics = page.locator('#outline a[data-topic-id]');
  const current = page.locator('#outline [aria-current=page]');
  const threads = page.locator(width < 1200 ? '#day-list a[data-thread-id]' : '#threads a[data-thread-id]');
  const cards = page.locator('#messages > .message-card');
  const field = page.locator('#inline-writing-body');
  const press = key => page.keyboard.press(key);
  const focused = async (locator, key) => {
    await press(key);
    if (key === 'ArrowRight' && width < 1200 && await page.locator('#all-threads[aria-busy]').count())
      await page.locator('#all-threads[aria-busy]').waitFor({ state: 'detached' });
    if (key === 'ArrowLeft' && width < 1200) await page.locator('#all-threads').waitFor({ state: 'hidden' });
    assert(await locator.evaluateAll(els => els.some(el => el === document.activeElement)),
      key + ' expected ' + locator + ', got ' + await page.evaluate(() => document.activeElement.outerHTML.slice(0, 125)));
  };
  async function capture(name) {
    const ring = await page.evaluate(() => {
      const at = document.activeElement, rect = at.getBoundingClientRect();
      const ring = at.querySelector('.message-words') ?? at;
      return at.matches(':focus-visible') && getComputedStyle(ring).outlineStyle !== 'none' &&
        rect.bottom > 0 && rect.top < innerHeight && document.documentElement.scrollWidth <= innerWidth;
    });
    assert(ring, name + ' needs a visible focus ring');
    if (CLEW_PICTURES) await page.screenshot({
      path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png') });
  }
  try {
    // The fixture starts fully read. Give each thread a read opener and
    // unread replies without changing thread membership or message IDs.
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      // The optional fill normally closes this gap before the first key.
      // Exercise arrow navigation while the page remains unavailable.
      if (name === 'topic_messages' && args.cursor && args.dossier_id) {
        return route.fulfill({ status: 400, json: { error: { code: 'VIEW_TOO_LARGE', message: 'Page unavailable.' } } });
      }
      if (name !== 'topic_opening') return route.continue();
      const response = await route.fetch(), json = await response.json();
      const lines = ['The east gate opens at eight.', 'I can bring the ladders.', 'The small crates are in the shed.'];
      for (const [index, item] of json.feed.items.entries()) {
        item.body = item.reply_to ? lines[index % lines.length] : 'Apple harvest, row ' + (index + 1);
        item.unread = Boolean(item.reply_to);
        if (item.unread) Object.assign(item, { author_id: 'maple', author_kind: 'agent' });
      }
      await route.fulfill({ response, json });
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await current.waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    assert(await topics.count() >= 3 && await page.locator('#threads a[data-thread-id]').count() >= 2 && await cards.count() >= 3);
    assert(await page.evaluate(() => Array.from(document.styleSheets).every(sheet =>
      Array.from(sheet.cssRules).every(rule => !rule.cssText.includes(':has(')))));
    const start = reads.length;
    const firstNew = page.locator('#messages .message-card.unread').first();
    await focused(current, 'ArrowLeft');
    await capture('topics');
    await focused(topics.first(), 'Home');
    await focused(topics.nth(1), 'ArrowDown');
    await focused(topics.last(), 'End');
    await focused(topics.nth(await topics.count() - 2), 'ArrowUp');
    await focused(firstNew, 'ArrowRight');
    await focused(cards.first(), 'Home');
    const gap = page.locator('#messages > button.history-gap:visible');
    await focused(gap, 'ArrowDown');
    await focused(cards.nth(1), 'ArrowDown');
    await capture('messages');
    // Remember a different row from the initial unread and first thread.
    await focused(cards.nth(2), 'ArrowDown');
    for (let repeat = 0; repeat < 2; repeat++) {
      await focused(current, 'ArrowLeft');
      await focused(cards.nth(2), 'ArrowRight');
      await focused(threads.first(), 'ArrowRight');
      await focused(threads.nth(1), 'ArrowDown');
      if (!repeat) await capture('threads');
      await focused(cards.nth(2), 'ArrowLeft');
      await focused(threads.nth(1), 'ArrowRight');
      await focused(threads.first(), 'ArrowUp');
      await focused(cards.nth(2), 'ArrowLeft');
    }
    await focused(cards.last(), 'End');
    await focused(cards.nth(await cards.count() - 2), 'ArrowUp');
    await focused(cards.first(), 'Home');
    const box = page.locator('#threads');
    await box.evaluate(el => { el.inert = true; });
    await focused(cards.first(), 'ArrowRight');
    await box.evaluate(el => { el.inert = false; });
    await focused(gap, 'ArrowDown');
    await cards.nth(1).evaluate(el => { el.hidden = true; });
    await focused(cards.nth(2), 'ArrowDown');
    await cards.nth(1).evaluate(el => { el.hidden = false; });
    await focused(cards.nth(2), 'Shift+ArrowDown');
    // Shift-Command-Right now marks a thread done (check-topic-page).
    // An unassigned combination must still leave focus and selection alone.
    await focused(cards.nth(2), 'Alt+Meta+Shift+ArrowRight');
    // A composition, a claimed key and an open menu keep their own keys.
    assert(await page.evaluate(() => {
      const at = document.activeElement;
      for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, {}]) {
        const key = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true, ...options });
        if (options.keyCode) Object.defineProperty(key, 'keyCode', { value: options.keyCode });
        if (!Object.keys(options).length) key.preventDefault();
        at.dispatchEvent(key);
        if (at !== document.activeElement || (Object.keys(options).length && key.defaultPrevented)) return false;
      }
      return true;
    }));
    await focused(threads.first(), 'ArrowRight');
    const menu = width < 1200 ? page.locator('#day-list') : box;
    await menu.evaluate(el => el.setAttribute('role', 'menu'));
    await threads.first().focus();
    await focused(threads.first(), 'ArrowDown');
    await menu.evaluate(el => el.removeAttribute('role'));
    await focused(cards.nth(2), 'ArrowLeft');
    // The fold observer may request one total as its row comes into view.
    // A keyboard stop on the gap must never request a page of messages.
    const count = ({ name, args }) => name === 'topic_messages' && args.exchange_layout &&
      args.limit === 1 && args.dossier_id && !args.cursor;
    assert(reads.filter(count).length <= 1);
    assert.deepEqual(reads.slice(start).filter(read =>
      ['topic_opening', 'topic_messages', 'workspace_topics'].includes(read.name) && !count(read)), []);

    // An ordinary Return on the link must go through the existing guard.
    await focused(current, 'ArrowLeft');
    // Holding Command-Return must start the real composer only once.
    await page.evaluate(() => {
      window.uses = 0;
      document.getElementById('new-thread').addEventListener('click', () => window.uses++);
    });
    await page.keyboard.down('Meta');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.up('Meta');
    await page.locator('#clew[data-new-thread] textarea:focus').waitFor();
    assert.equal(await page.evaluate(() => window.uses), 1);
    await press('Escape');
    await page.locator('#clew:not([data-new-thread]) #reply[data-journal=ready]').waitFor();
    if (width === 390) await page.locator('[aria-controls=topic-panel]').press('Enter');
    const trail = page.locator('#outline [data-topic-id=trail]');
    await trail.focus();
    await press('Enter');
    await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator('#outline [aria-current=page][data-topic-id=trail]').waitFor({ state: 'attached' });
    if (width === 390) {
      assert(await trail.isHidden());
      assert(await field.evaluate(el => !el.closest('[inert]')));
    } else assert(await trail.evaluate(el => el === document.activeElement));
    await field.fill('keep my draft');
    await field.evaluate(el => el.setSelectionRange(5, 5));
    await focused(field, 'ArrowRight');
    assert.equal(await field.evaluate(el => el.selectionStart), 6);
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'Home', 'End', 'Meta+Shift+ArrowRight']) {
      await focused(field, key);
    }
    assert.equal(await field.inputValue(), 'keep my draft');
    await field.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
    await focused(field, 'Enter');
    assert.equal((await field.inputValue()).replace('\n', ''), 'keep my draft');
    assert((await field.inputValue()).includes('\n'));
    await press('Escape');
    await focused(trail, 'ArrowLeft');
    await focused(page.locator('#messages .message-card:focus'), 'ArrowRight');
    assert.deepEqual(errors, []);
    return { width, traversals: 2, focusRestored: true, draftSafe: true, compositionSafe: true, activations: 1 };
  } finally {
    await page.close();
  }
}

// Use real clicks and taps. A lit row can have no DOM focus, and the
// pointer can remain over a different card after a keyboard move.
async function checkBubble(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: phone,
    viewport: { width, height: phone ? 844 : 900 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cards = page.locator('#messages > .message-card');
  const words = n => cards.nth(n).locator('.message-bubble > .message-words');
  async function point(n) {
    if (phone) await words(n).tap();
    else await words(n).click();
    assert(await cards.nth(n).evaluate(el => el.classList.contains('lit')), 'pointer must light row ' + n);
  }
  async function move(key, n) {
    await page.keyboard.press(key);
    assert.equal(await page.locator('#messages .lit').count(), 1);
    assert(await cards.nth(n).evaluate(el => el.matches('.lit:focus-visible') && el === document.activeElement),
      key + ' should focus and light row ' + n);
  }
  async function picture(n, name) {
    const ink = await words(n).evaluate(words => {
      const el = words.closest('.with-fold') ?? words;
      const style = getComputedStyle(el), rect = el.getBoundingClientRect();
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset,
        rect.left >= 4 && rect.right <= innerWidth - 4 && rect.top >= 4 && rect.bottom <= innerHeight - 4];
    });
    assert.deepEqual(ink, ['solid', '2px', '2px', true], name);
    if (CLEW_PICTURES) await page.screenshot({
      path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-bubble-' + name + '.png') });
  }
  try {
    await page.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
      const response = await route.fetch(), json = await response.json();
      const lines = ['The gate opens at eight.', 'Pack the apples.\nLabel the crates.\nStack them by the gate.',
        'I can bring the ladders.', '```js\nconst crates = 12;\n```', 'See you at the orchard.'];
      json.feed = expandPositions(json.feed);
      const items = json.feed.items.slice(0, lines.length);
      items.forEach((item, i) => Object.assign(item, {
        author_id: i === 2 ? 'reader' : i % 2 ? 'maple' : 'rowan', author_kind: i === 2 ? 'human' : 'agent',
        writer_id: null, body: lines[i], reply_to: i ? items[0].id : null, reply_basis: null,
        sent_ms: new Date().setHours(8, 20 + i, 0, 0), preview: false, unread: i >= 3,
        stack_position: { ...items[0].stack_position, root_id: items[0].id },
      }));
      json.feed.dossiers = [{ root_id: items[0].id, message_cursor: null }];
      json.feed.items = items;
      json.feed.newest_seq = items.at(-1).seq;
      await route.fulfill({ response, json });
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await words(4).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await words(3).locator('.md-pre').waitFor();
    assert(await cards.nth(2).evaluate(el => el.classList.contains('own')));
    await point(2);
    await move('ArrowUp', 1);
    await page.keyboard.press('x');
    assert.equal(await cards.nth(1).getAttribute('data-fold-lines'), '2');
    await picture(1, 'folded');
    await move('ArrowUp', 0);
    await picture(0, 'plain');
    await point(2);
    await move('ArrowDown', 3);
    await picture(3, 'code');
    await move('ArrowUp', 2);
    await picture(2, 'own');
    await move('ArrowUp', 1);
    await page.keyboard.press('x');
    assert.equal(await cards.nth(1).getAttribute('data-fold-lines'), null);
    assert.deepEqual(errors, []);
    return { pointer: phone ? 'tap' : 'click', focus: ['folded', 'plain', 'code', 'own'], foldAndReopen: true };
  } finally {
    await page.close();
  }
}

const directory = await mkdtemp(join(scratch, 'keys-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const { origin, instance, builds } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1280, 390]) {
        const result = await check(browser, origin, width);
        if (width !== 1280) result.bubbles = await checkBubble(browser, origin, width);
        console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), builds, ...result }));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
