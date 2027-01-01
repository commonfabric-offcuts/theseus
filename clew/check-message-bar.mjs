// Scroll real messages on a disposable board and check both menus and the phone dock.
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

async function check(browser, origin, width, data) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  const engine = browser.browserType().name(), errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  const frames = () => page.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
  const bounds = node => node.evaluate(el => {
    const { top, right, bottom, left, width, height } = el.getBoundingClientRect();
    return { top, right, bottom, left, width, height };
  });
  const held = page.locator('#held .held-line'), menu = page.getByRole('menu');
  const fit = (actual, expected, label) =>
    assert(Math.abs(actual - expected) < 1.1, label + ' got ' + actual + ', expected ' + expected);
  try {
    await page.goto(origin + '/clew/?topic=' + data.topic + '&message=' + data.peer);
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    await frames();
    const lines = await page.locator('#topic-title').evaluate(el =>
      Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    if (!phone) assert.equal(lines, data.topic === 'harbor' ? 1 : 3, 'topic lines at ' + width);
    if (width === 1280) {
      // Open the continuation if the targeted preview skipped it.
      const run = page.locator('.message-card[data-id="' + data.run + '"]');
      if (!await run.count()) await page.locator('.history-gap:visible').last().click();
      await run.waitFor();
    }
    const focus = async (card, bar) => {
      const hover = await bounds(bar);
      const y = await card.evaluate(el => el.getBoundingClientRect().top);
      await page.keyboard.press('Tab');
      await card.evaluate(el => {
        const previous = el.previousElementSibling;
        if (!previous.hasAttribute('tabindex')) previous.tabIndex = -1;
        previous.focus({ preventScroll: true });
      });
      await page.keyboard.press('ArrowDown');
      await card.evaluate((el, top) => scrollBy(0, el.getBoundingClientRect().top - top), y);
      await frames();
      assert(await card.evaluate(el => el.matches(':focus-visible')), 'ArrowDown should light the message outline');
      assert.deepEqual(await bounds(bar), hover);
    };
    const expand = async (card, bubble) => {
      if (await card.getAttribute('data-fold-lines')) await card.locator('.message-fold').click();
      const more = bubble.locator('.message-more');
      if (await more.isVisible()) {
        await more.click();
        await more.waitFor({ state: 'detached' });
        await frames();
      }
      return async top => {
        await bubble.evaluate((el, y) => scrollBy(0, el.getBoundingClientRect().top - y), top);
        await frames();
      };
    };
    for (const author of ['peer', 'own']) {
      const card = page.locator('.message-card[data-id="' + data[author] + '"]');
      const bubble = card.locator('.message-bubble'), bar = card.locator('.message-bar');
      const button = bar.locator('[data-action=more]');
      await card.waitFor();
      assert.equal(await card.evaluate(el => el.classList.contains('own')), author === 'own');
      const place = await expand(card, bubble);
      await place(410);
      const start = await bounds(bubble);
      assert(start.height > 900, JSON.stringify(start));
      const layout = () => page.evaluate(() => [scrollY, document.documentElement.scrollHeight,
        ...Array.from(document.querySelectorAll('.message-bubble'), el => el.getBoundingClientRect().top)]);
      const before = await layout();
      if (phone) await page.touchscreen.tap(start.left + 40, start.top + 60);
      else await page.mouse.move(start.left + 40, start.top + 60);
      await bar.waitFor();
      await frames();
      assert.deepEqual(await layout(), before);
      if (phone) {
        const dock = await bounds(bar);
        assert.equal(dock.bottom, 844);
        assert.equal(dock.width, width);
        assert((await bounds(button)).height >= 44);
        await button.tap();
        await menu.waitFor();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        continue;
      }
      const capture = async state => {
        if (CLEW_PICTURES && width >= 1280) await page.screenshot({
          path: join(CLEW_PICTURES, [engine, width, data.topic, author, state].join('-') + '.png') });
      };
      const corner = async () => {
        const box = await bounds(bar), rect = await bounds(bubble);
        fit(box.bottom, rect.top + (author === 'peer' ? -6 : 12), 'bubble top');
        fit(box.right, rect.right, 'right edge');
      };
      await corner();
      await capture('top');
      await place(-start.height / 2);
      await held.waitFor();
      await frames();
      const edge = (await bounds(held)).bottom + 6;
      const box = await bounds(bar), rect = await bounds(bubble);
      fit(box.top, edge, 'held title clearance');
      fit(box.right, rect.right, 'sticky right edge');
      await capture('middle');
      const heading = page.locator('#held-more');
      const reachable = () => heading.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      assert(await reachable());
      const pos = await bounds(button);
      await button.click();
      await menu.waitFor();
      const popup = await bounds(menu);
      fit(popup.right, pos.right, 'menu anchor');
      fit(popup.top, Math.min(pos.bottom, 900 - 8 - popup.height), 'menu top');
      assert(popup.bottom <= 900 && popup.left >= 0);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      await place(edge + box.height - 12 - rect.height);
      const end = await bounds(bar);
      fit(end.bottom, (await bounds(bubble)).bottom, 'end of message');
      await capture('end');
      // Move the bar behind the held menu, then behind the topic title.
      // At both overlaps the heading must own the actual hit area.
      for (const header of [heading, page.locator('#topic-title')]) {
        const h = await bounds(header);
        await place(h.top + h.height / 2 + box.height / 2 - rect.height);
        const behind = await bounds(bar);
        fit(behind.bottom, (await bounds(bubble)).bottom, 'leaving the viewport');
        assert(await reachable());
        assert(await header.evaluate((el, y) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.right - 12, y));
        }, behind.top + behind.height / 2));
      }
      await place(410);
      await corner();
      await place(-start.height / 2);
      fit((await bounds(bar)).top, (await bounds(held)).bottom + 6, 'second pass');
      if (width === 1280) {
        await place(410);
        await page.mouse.move(start.left + 48, start.top + 60);
        await frames();
        await focus(card, bar);
        assert.equal(await card.locator('.message-name').isVisible(), author === 'peer');
        if (author === 'peer') assert((await bounds(bar)).left > (await bounds(card.locator('.message-name'))).right);
        await capture('focus');
      }
    }
    if (width === 1280) {
      const card = page.locator('.message-card[data-id="' + data.run + '"]');
      const bubble = card.locator('.message-bubble'), bar = card.locator('.message-bar');
      await bubble.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frames();
      assert(await card.evaluate(el => el.classList.contains('continued')));
      assert(!await card.locator('.message-name').isVisible());
      await bubble.hover();
      await bar.waitFor();
      await frames();
      await focus(card, bar);
      const rect = await bounds(bubble), box = await bounds(bar);
      assert(rect.width >= 340);
      fit(box.right, rect.right, 'continued right edge');
      fit(box.bottom, rect.top + 12, 'continued padding');
      const first = await card.locator('.message-words').evaluate(el => {
        const line = document.createRange();
        line.selectNodeContents(el);
        return line.getClientRects()[0].top;
      });
      assert(box.bottom <= first);
      if (CLEW_PICTURES) await page.screenshot({
        path: join(CLEW_PICTURES, [engine, width, data.topic, 'run-focus'].join('-') + '.png') });
    }
    if (width === 1280 && data.edited) {
      await page.goto(origin + '/clew/?topic=' + data.topic + '&message=' + data.edited);
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      const card = page.locator('.message-card.own[data-id="' + data.edited + '"]');
      const bubble = card.locator('.message-bubble'), bar = card.locator('.message-bar');
      const edited = card.locator('.message-edited');
      await edited.waitFor();
      const place = await expand(card, bubble);
      await place(410);
      const rect = await bounds(bubble);
      await page.mouse.move(rect.left + 50, rect.top + 64);
      await bar.waitFor();
      await frames();
      const checkLabel = async state => {
        const box = await bounds(bar), label = await bounds(edited);
        fit(box.left, rect.left, 'edited left edge');
        fit(box.bottom, rect.top + (label.left - box.right >= 8 ? -6 : 12), 'edited clearance');
        if (CLEW_PICTURES) await page.screenshot({
          path: join(CLEW_PICTURES, engine + '-1280-edited-' + state + '.png') });
      };
      await checkLabel('short');
      // The longer history caption is supplied by a separate change.
      await edited.evaluate(el => { el.textContent = 'Edited Dec 31, 1:40 PM, first sent Dec 30, 1:35 PM'; });
      await frames();
      await checkLabel('long');
      // Keep the caption readable even at the 340px boundary.
      await bubble.evaluate(el => { el.style.width = '340px'; });
      await frames();
      const tight = await bounds(bar), narrow = await bounds(bubble);
      if (CLEW_PICTURES) await page.screenshot({
        path: join(CLEW_PICTURES, engine + '-1280-edited-tight.png') });
      fit(tight.bottom, narrow.top + 12, 'crowded label overlap');
      assert(tight.right <= (await bounds(edited)).left - 7.9, 'bar covers edit label');
      await bubble.evaluate(el => { el.style.width = ''; });
      await frames();
      await place(-rect.height / 2);
      await frames();
      const box = await bounds(bar);
      fit(box.left, rect.left, 'edited sticky side');
      fit(box.top, (await bounds(held)).bottom + 6, 'edited sticky top');
      if (CLEW_PICTURES) await page.screenshot({
        path: join(CLEW_PICTURES, engine + '-1280-edited-scrolled.png') });
    }
    if (width === 1280 && data.other) {
      await page.goto(origin + '/clew/?topic=' + data.topic + '&message=' + data.other);
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      const card = page.locator('.message-card[data-id="' + data.other + '"]');
      const bubble = card.locator('.message-bubble'), bar = card.locator('.message-bar');
      const name = card.locator('.message-name'), edited = card.locator('.message-edited');
      await edited.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await bubble.evaluate(el => { el.style.width = '340px'; });
      const place = await expand(card, bubble);
      for (const [state, title] of [['peer', 'Engineering Coordinator'],
        ['limit', 'Engineering Coordinator for the entire northern shoreline survey team']]) {
        await page.mouse.move(1, 1);
        await name.evaluate((el, title) => { el.textContent = title; }, title);
        await place(410);
        const before = await bounds(bubble);
        await page.mouse.move(before.left + 20, before.top + 40);
        await bar.waitFor();
        await frames();
        const box = await bounds(bar), mark = await bounds(edited);
        if (CLEW_PICTURES) await page.screenshot({
          path: join(CLEW_PICTURES, engine + '-1280-edited-' + state + '.png') });
        fit(box.left, mark.right + 8, 'peer edit clearance');
        fit(box.bottom, before.top - 6, 'peer focus ring');
        assert(box.right <= (await bounds(card)).right + .1);
        assert.deepEqual(await bounds(bubble), before);
        assert(await edited.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.right - 4, r.bottom - 4));
        }), 'actions obscure Edited');
        if (state === 'limit') {
          assert(await name.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
          fit(box.right, (await bounds(card)).right, 'column edge');
          // Crossing the threshold while the bar is open must free the name
          // and then reserve the space again without another pointer event.
          await bubble.evaluate(el => { el.style.width = '339px'; });
          await frames();
          fit((await bounds(bar)).left, (await bounds(bubble)).right + 6, 'beside');
          assert.equal(await name.evaluate(el => getComputedStyle(el).textOverflow), 'clip');
          await bubble.evaluate(el => { el.style.width = '340px'; });
          await frames();
          fit((await bounds(bar)).left, box.left, 'back above the message');
        }
        await place(-before.height / 2);
        fit((await bounds(bar)).left, box.left, 'peer sticky side');
        await page.mouse.move(1, 1);
        await bar.waitFor({ state: 'detached' });
        assert.equal(await name.evaluate(el => getComputedStyle(el).textOverflow), 'clip');
      }
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, topic: data.topic, lines, authors: 2, phone }));
  } finally { await page.close(); }
}

const directory = await mkdtemp(join(scratch, 'bar-'));
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-message-bar.py', import.meta.url)),
  fixture, checkout, directory], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const { origin, instance, short, wide, narrow } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1280, 1440, 1200, 390]) {
        for (const data of [short, width === 1440 ? wide : narrow]) await check(browser, origin, width, data);
      }
    } finally { await browser.close(); }
  }
} finally {
  if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
