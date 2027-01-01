// Topic menu marks, clipping and keyboard focus on a disposable board.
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
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function check(browser, origin, width) {
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ colorScheme: 'dark', hasTouch: phone, isMobile: phone,
    viewport: { width, height: phone ? 844 : 900 } });
  page.setDefaultTimeout(6000);
  const visits = watchPage(page);
  const row = id => page.locator('#outline a[data-topic-id="' + id + '"]');
  const current = row('orchard'), ask = row('moorings'), long = row('trail'), number = row('harbor');
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const capture = async name => {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, name].join('-') + '.png') });
  };
  const marks = () => page.locator('#outline a, #threads a').evaluateAll(rows => rows.flatMap(link => {
    const dots = link.querySelector('.rail-actions');
    if (!dots?.getClientRects().length) return [];
    const style = getComputedStyle(dots);
    if (style.opacity === '0' || getComputedStyle(dots, '::after').content === 'none') return [];
    return [[link.dataset.topicId ?? 'thread', style.backgroundColor]];
  }));
  const only = async id => assert.deepEqual(await marks(), [[id, 'rgba(0, 0, 0, 0)']]);
  const layout = () => page.locator('#outline a').evaluateAll(rows => rows.map(link =>
    [link, ...link.children].map(el => el.getBoundingClientRect().toJSON())));
  const title = async link => {
    await link.hover();
    await frame();
    return link.getAttribute('title');
  };
  try {
    await visits.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    if (phone) await page.locator('#phone-nav [aria-controls=topic-panel]').tap();
    await current.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await frame();
    assert.equal(await ask.locator('small').textContent(), 'Ask');
    assert.match(await number.locator('small').textContent(), /^\d+$/);
    if (phone) {
      assert((await marks()).some(([id]) => id === 'orchard'));
      assert(await current.locator('.rail-actions').evaluate(el => el.offsetWidth >= 44 && el.offsetHeight >= 44));
      assert(await page.locator('#outline a').evaluateAll(rows => rows.every(link =>
        link.getBoundingClientRect().height >= 44 && link.getBoundingClientRect().right <= innerWidth)));
      await capture('topics');
      await long.tap();
      await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    } else {
      const before = await layout();
      const path = () => page.locator('#topic-line').getAttribute('d');
      const initial = await path();
      // Even a short, folded thread must exercise the opaque sticky title.
      const space = await page.addStyleTag({ content: 'body { min-height: 200vh; }' });
      await page.evaluate(() => scrollTo(0, 215));
      await page.locator('#held-connector #thread-line[d]').waitFor({ state: 'attached' });
      await frame();
      await capture('scrolled');
      assert.equal(await page.locator('#held-connector #topic-line[d]').count(), 1);
      assert.equal(await page.locator('#topic-line').count(), 1);
      await page.evaluate(() => scrollTo(0, 0));
      await space.evaluate(node => node.remove());
      await page.locator('#topic-connector #thread-line[d]').waitFor({ state: 'attached' });
      await frame();
      assert.equal(await page.locator('#topic-connector #topic-line[d]').count(), 1);
      assert.equal(await path(), initial);
      await page.mouse.move(1, 1);
      await page.keyboard.press('ArrowLeft');
      assert(await current.evaluate(el => el.matches(':focus-visible')));
      await only('orchard');
      await capture('keyboard');
      assert.equal(await title(page.locator('#threads a').first()), null);
      await only('thread');
      const thread = page.locator('#current-thread');
      assert.equal(await title(thread), await thread.locator('span').textContent());
      assert.equal(await title(ask), null);
      await only('moorings');
      assert.deepEqual(await layout(), before);
      await capture('ask');
      assert.equal(await title(number), null);
      await only('harbor');
      assert.equal(await title(long), await long.locator('span').textContent());
      await only('trail');
      await capture('long');
      // Keep the same hovered row as a live change shortens its label.
      const full = await long.locator('span').textContent();
      await long.locator('span').evaluate(el => { el.textContent = 'Pier'; });
      await frame();
      assert.equal(await long.getAttribute('title'), null);
      await long.locator('span').evaluate((el, text) => { el.textContent = text; }, full);
      await frame();
      assert.equal(await long.getAttribute('title'), full);
      await page.mouse.move(1, 1);
      await only('orchard');
      assert.equal(await title(current), null);
      assert.deepEqual(await layout(), before);
      assert.equal(await path(), initial);
      await capture('current');
      const open = async link => {
        await link.hover();
        await frame();
        const label = await link.locator('span').boundingBox();
        const end = label.x + label.width;
        const connector = await path();
        assert(connector.includes(' M' + (end + 9) + ' '));
        const box = await link.boundingBox();
        const turn = Number(connector.split(' M')[1].split(' Q')[1].split(' ')[0]);
        assert(turn > box.x + box.width, 'line must clear menus on neighboring rows');
        await page.mouse.click(end - 9, label.y + label.height / 2);
        await page.getByRole('menu').locator('[data-command=read]:not([aria-disabled=true])').waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('menu').waitFor({ state: 'detached' });
      };
      await open(current);
      await open(current);
      await long.locator('span').click();
      await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      assert.equal(await title(long), await long.locator('span').textContent());
      await only('trail');
      await capture('long-open');
      await open(long);
    }
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine, width, passed: true }));
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'hover-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-topics.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    host.stdin.write('hover\n');
    assert.equal(JSON.parse((await lines.next()).value).ready, true);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1200, 1440, 390]) {
      try { await check(browser, origin, width); }
      catch (error) { console.error(engine.name(), width, error); process.exitCode = 1; }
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
