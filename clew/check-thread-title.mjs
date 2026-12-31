import assert from 'node:assert/strict';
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
  let withCover = false;
  const errors = [];
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async text => { window.threadCopied = text; },
    });
  });
  page.on('pageerror', error => errors.push(error.message));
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
      for (const item of json.feed.items) {
        const root = item.stack_position?.root_id ?? item.id;
        const cover = withCover ? { root_id: root, by: item.author_id, at_ms: item.sent_ms,
          revision: 1, stands: 'Six orchard gates are ready.' } : null;
        const title = { name: { text: words }, name_revision: 1, cover, cover_revision: Number(withCover) };
        item.stack_position = { ...item.stack_position, root_id: root, ...title };
        if (root === item.id) item.acts = { ...item.acts, ...title };
      }
      await route.fulfill({ response, json });
    });
    async function open() {
      await page.goto(origin + '/clew/?topic=orchard' + (withCover ? '&view=cover' : ''));
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await title.and(page.getByRole('button', { name: words })).waitFor();
    }
    await open();
    assert(await info.isHidden());
    await at(title);
    await info.waitFor();
    assert.match(await info.textContent(), /Started.+People.+Messages/s);
    assert.match(await info.locator('[data-thread-count]').textContent(), /^\d+\+?, last one at /);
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
    await info.waitFor({ state: 'hidden' });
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
        assert.deepEqual(await page.evaluate(() => window.titleToggles), []);
        await page.keyboard.press('Escape');
      }
    }
    if (CLEW_COMBINED) {
      await at(title);
      await info.waitFor();
      await at(info.getByRole('button', { name: 'Rename' }));
      await page.getByRole('textbox', { name: 'Thread title' }).waitFor();
      await picture('rename');
      await page.keyboard.press('Escape');
    }
    await at(page.locator('#close-thread'));
    await page.locator('#all-threads').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#all-threads').waitFor({ state: 'hidden' });
    withCover = true;
    await open();
    await cover.getByText('Six orchard gates are ready.').waitFor();
    await at(title);
    await cover.waitFor({ state: 'hidden' });
    await at(title);
    await cover.waitFor();
    await picture('cover');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const history = page.locator('#messages button.stack-run[aria-expanded=false]:visible');
    if (await history.count()) await at(history);
    await page.locator('#messages .message-card:visible').nth(9).waitFor();
    await page.evaluate(() => scrollTo({ top: 450, behavior: 'instant' }));
    await held.waitFor();
    assert((await held.boundingBox()).height >= (phone ? 44 : 36));
    await picture('held');
    await at(held);
    await page.locator('#cover-drop #thread-cover').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#cover-drop').waitFor({ state: 'hidden' });
    await at(page.locator('#held-close-thread'));
    await page.locator('#all-threads').waitFor();
    assert.deepEqual(errors, []);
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
