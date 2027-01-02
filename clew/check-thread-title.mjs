import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_COMBINED } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const fixtureProcess = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(fixtureProcess, 'exit');
const lines = createInterface({ input: fixtureProcess.stdout })[Symbol.asyncIterator]();
const words = 'Orchard gates after the winter rains and before the next planting season near the north end';
const shortWords = 'East pier opening';

async function exercise(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 650 }, hasTouch: phone, colorScheme: 'dark' });
  const engine = browser.browserType().name();
  page.setDefaultTimeout(7000);
  const title = page.locator('#thread-title'), info = page.locator('#thread-info'), cover = page.locator('#thread-cover');
  const held = page.locator('.held-title'), titleMenu = page.locator('#thread-more');
  const at = (node, options) => phone ? node.tap(options) : node.click(options);
  const picture = name => CLEW_PICTURES && (phone || width === 1280)
    ? page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + name + '.png') }) : null;
  let withCover = false, short = false;
  const visits = watchPage(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async text => { window.threadCopied = text; },
    });
  });
  try {
    for (let index = 0; index < 16; index++) {
      fixtureProcess.stdin.write('orchard\n');
      const { value } = await lines.next();
      assert.equal(JSON.parse(value).topic, 'orchard');
    }
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
      const response = await route.fetch(), json = await response.json();
      json.feed = expandPositions(json.feed);
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      if (!withCover) for (const row of json.feed.dossiers ?? []) {
        if (row.message_cursor != null) row.reply_total = 250;
      }
      for (const item of json.feed.items) {
        const root = item.stack_position?.root_id ?? item.id;
        const stands = 'Six orchard gates are ready.' + (CLEW_COMBINED && !phone
          ? '\n\nCheck the east wall before unloading. Keep the carts behind the fence until the grounds are clear. The west path is still too soft for the trucks.' : '');
        const cover = withCover ? { root_id: root, by: item.author_id, at_ms: item.sent_ms,
          revision: 1, stands } : null;
        if (!withCover) item.sent_ms = yesterday.getTime();
        const title = { name: { text: short ? shortWords : words }, name_revision: 1, cover,
          cover_revision: Number(withCover) };
        item.stack_position = { ...item.stack_position, root_id: root, ...title };
        if (root === item.id) item.acts = { ...item.acts, ...title };
      }
      await route.fulfill({ response, json });
    });
    async function open() {
      await visits.goto(origin + '/clew/?topic=orchard' + (withCover ? '&view=cover' : short ? '&view=short' : ''));
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await title.and(page.getByRole('button', { name: short ? shortWords : words })).waitFor();
    }
    if (CLEW_PICTURES && (phone || width === 1280)) {
      short = true;
      await open();
      await picture('rest');
      if (phone) await at(title);
      else await title.hover();
      await picture('lit');
      short = false;
    }
    await open();
    assert(await page.getByRole('heading', { level: 2, name: words }).isVisible());
    assert(await info.isHidden());
    if (!phone) await page.mouse.move(1, 1);
    await picture('wrapped-rest');
    await at(title);
    assert(await info.isVisible(), 'The first click opens the info card immediately');
    assert.match(await info.textContent(), /Started.+People.+Messages/s);
    assert.match(await info.locator('[data-thread-count]').textContent(), /^\d+\+?, last one yesterday at /);
    if ((await info.locator('[data-thread-count]').textContent()).startsWith('251,')) {
      assert.match(await info.locator('[data-thread-people]').textContent(), / and others$/);
    }
    if (phone) {
      const left = await title.locator('span').evaluate(el => el.getBoundingClientRect().left);
      const people = await page.locator('#thread-people').evaluate(el =>
        el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
      assert(Math.abs(left - people) < 1);
      assert((await page.locator('#close-thread').boundingBox()).width >= 44);
    }
    for (const label of ['Rename', 'Copy link']) assert(await info.getByRole('button', { name: label }).isVisible());
    assert((await title.boundingBox()).height >= (phone ? 44 : 36));
    await picture('info');
    await at(info.getByRole('button', { name: 'Copy link' }));
    await page.waitForFunction(() => typeof window.threadCopied === 'string');
    const copied = new URL(await page.evaluate(() => window.threadCopied));
    assert.equal(copied.origin, origin);
    assert.equal(copied.pathname, '/clew/');
    assert.equal(copied.searchParams.get('topic'), 'orchard');
    assert.equal(copied.searchParams.get('message'), await page.locator('#messages').getAttribute('data-thread-id'));
    await page.keyboard.press('Escape');
    assert(await info.isHidden());
    await at(title);
    await info.waitFor();
    await at(page.locator('#topic-title'));
    assert(await info.isVisible(), 'An outside click leaves the info open');
    const draft = page.locator('#inline-writing-body');
    await draft.fill('Keep these reply words.');
    await draft.press('Escape');
    assert(await info.isVisible(), 'The writing box handles Escape before the info card');
    assert.equal(await draft.inputValue(), 'Keep these reply words.');
    assert.notEqual(await title.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Escape');
    await info.waitFor({ state: 'hidden' });
    // Escape already closes the composer and preserves its draft. Let
    // any outstanding viewport adjustment settle before returning to the title.
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      scrollTo({ top: 0, behavior: 'instant' });
    });
    await title.waitFor();
    await at(titleMenu);
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await page.keyboard.press('Escape');
    if (!phone) {
      await title.press('Enter');
      await info.waitFor();
      await title.press('Space');
      await info.waitFor({ state: 'hidden' });
      await title.press('Shift+F10');
      await menu.waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await title.getAttribute('aria-expanded'), 'false');
      await title.click({ button: 'right' });
      await menu.waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await title.getAttribute('aria-expanded'), 'false');
      const firstLine = await title.evaluate(node => {
        const text = node.firstElementChild.firstChild, range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 12);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y: y + height / 2, end: x + width };
      });
      const controlsBox = await titleMenu.boundingBox();
      assert(Math.abs(firstLine.y - (controlsBox.y + 17.5)) <= 4, 'Thread actions align with the first title line');
      assert(Math.abs(firstLine.x - (await page.locator('#thread-people').boundingBox()).x) < 1);
      await page.mouse.move(firstLine.x + 2, firstLine.y);
      await page.mouse.down();
      await page.mouse.move(firstLine.end, firstLine.y, { steps: 8 });
      await page.mouse.up();
      assert((await page.evaluate(() => getSelection().toString())).length >= 4);
      assert(await info.isHidden());
      await page.evaluate(() => getSelection().removeAllRanges());
      if (CLEW_COMBINED) {
        const changes = await title.evaluate(node => {
          window.titleToggles = [];
          new MutationObserver(records => window.titleToggles.push(...records.map(record => record.oldValue)))
            .observe(node, { attributeFilter: ['aria-expanded'], attributeOldValue: true });
          return node.getAttribute('aria-expanded');
        });
        assert.equal(changes, 'false');
        await title.dblclick({ position: { x: 18, y: 15 } });
        await page.getByRole('textbox', { name: 'Thread title' }).waitFor();
        await picture('rename');
        assert(await info.isHidden());
        assert.deepEqual(await page.evaluate(() => window.titleToggles), ['false', 'true']);
        await page.keyboard.press('Escape');
        await at(title);
        assert(await info.isVisible());
        await page.evaluate(() => { window.titleToggles.length = 0; });
        await title.dblclick({ position: { x: 18, y: 15 } });
        await page.getByRole('textbox', { name: 'Thread title' }).waitFor();
        assert(await info.isVisible());
        assert.deepEqual(await page.evaluate(() => window.titleToggles), ['true', 'false']);
        await page.keyboard.press('Escape');
        await at(title);
      }
    }
    if (CLEW_COMBINED) {
      await at(title);
      await info.waitFor();
      await at(info.getByRole('button', { name: 'Rename' }));
      await page.getByRole('textbox', { name: 'Thread title' }).waitFor();
      await picture('rename');
      await page.keyboard.press('Escape');
      assert(await info.isVisible(), 'Canceling rename keeps the info card open');
      await open();
    }
    async function closeAndReturn(button) {
      const id = await page.locator('#messages').getAttribute('data-thread-id');
      assert(id);
      const words = await draft.inputValue();
      assert(words, 'Exercise Close with a saved reply');
      assert.equal(await button.getAttribute('aria-controls'), 'topic-list');
      assert.equal(await button.getAttribute('aria-keyshortcuts'), 'Meta+ArrowRight');
      await at(button);
      await page.locator('#topic-list:visible').waitFor();
      assert(await page.locator('#all-threads').isHidden());
      assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), '');
      assert.equal(await page.locator('#messages .message-card, #reply textarea').count(), 0);
      const row = page.locator('#topic-list a[data-thread-id="' + id + '"]');
      await row.waitFor();
      await page.waitForFunction(link => link === document.activeElement, await row.elementHandle());
      await at(row);
      await page.locator('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
      assert.equal(await draft.inputValue(), words);
    }
    await closeAndReturn(page.locator('#close-thread'));
    await at(title);
    await info.waitFor();
    await at(title);
    await info.waitFor({ state: 'hidden' });
    withCover = true;
    fixtureProcess.stdin.write('orchard\n');
    assert.equal(JSON.parse((await lines.next()).value).topic, 'orchard');
    await cover.getByText('Six orchard gates are ready.').waitFor();
    await open();
    await cover.getByText('Six orchard gates are ready.').waitFor();
    if (CLEW_COMBINED && !phone) {
      await page.evaluate(() => scrollTo({ top: 36, behavior: 'instant' }));
      const top = await page.evaluate(() => scrollY);
      assert(top > 0, 'Measure the long cover from a scrolled reading position');
      const coverTop = (await cover.boundingBox()).y;
      await title.dblclick({ position: { x: 18, y: 15 } });
      await page.getByRole('textbox', { name: 'Thread title' }).waitFor();
      assert(await cover.isVisible(), 'Double-click restores the open cover');
      assert.equal(await page.evaluate(() => scrollY), top);
      await picture('open-cover-rename');
      await page.keyboard.press('Escape');
      assert(Math.abs((await cover.boundingBox()).y - coverTop) < 1);
    }
    await at(title);
    await cover.waitFor({ state: 'hidden' });
    await draft.fill('Keep these words when closing a scrolled thread.');
    await draft.blur();
    async function scrollToHeld() {
      const history = page.locator('#messages button.stack-run[aria-expanded=false]:visible');
      if (await history.count()) await at(history);
      await page.locator('#messages .message-card:visible').nth(9).waitFor();
      await page.evaluate(() => scrollTo({ top: 450, behavior: 'instant' }));
      await held.waitFor();
    }
    await scrollToHeld();
    await at(held);
    const go = page.locator('#cover-drop [data-go]');
    await page.locator('#cover-drop #thread-cover:visible').waitFor();
    // A new scroll before rendering must still bring back the held title.
    await go.evaluate(button => {
      button.click();
      scrollTo({ top: 450, behavior: 'instant' });
    });
    await held.waitFor();
    await at(held);
    await go.waitFor();
    await at(go);
    await page.locator('#cover-home #thread-cover:visible').waitFor();
    await held.waitFor({ state: 'hidden' });
    assert(await title.evaluate(node => node === document.activeElement));
    await at(title);
    await cover.waitFor({ state: 'hidden' });
    await at(title);
    await cover.waitFor();
    await picture('cover');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await scrollToHeld();
    assert((await held.boundingBox()).height >= (phone ? 44 : 36));
    await picture('held');
    await at(held);
    await page.locator('#cover-drop #thread-cover').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#cover-drop').waitFor({ state: 'hidden' });
    if (phone) {
      assert(await page.locator('#held-close-thread').isHidden());
      assert((await held.boundingBox()).height <= 45, 'The phone held title stays on one line');
      assert(await page.locator('.held-topic').evaluate(node => node.scrollWidth <= node.clientWidth),
        'The short topic name stays readable before the shortened thread title');
      await at(page.locator('.held-back').filter({ hasText: 'orchard' }));
      await page.locator('#topic-panel').waitFor();
      await at(page.locator('#topic-panel .panel-back'));
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    }
    await closeAndReturn(page.locator(phone ? '#close-thread' : '#held-close-thread'));
    assert.deepEqual(visits.failures(), []);
    console.log(engine, width, 'inline title, info, cover, menus, selection, held title and close');
  } finally {
    await page.close();
  }
}

try {
  const { origin } = JSON.parse((await lines.next()).value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1200, 390, 1280]) await exercise(browser, origin, width);
    } finally {
      await browser.close();
    }
  }
} finally {
  fixtureProcess.stdin.end();
  await exited;
}
