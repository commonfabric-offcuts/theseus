// Run from the checkout being served. Use --before for matching Live frames.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = ''] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['for-you-window.mjs', 'stack-look.css', ...(before ? [] : ['for-you-sheet.mjs'])]);
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
const results = [];
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1.5, actual + ' expected ' + expected);
async function exercise(height, look, key) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/for_you_done_1508.py']);
  const { control, exit, errors } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 390, height }, hasTouch: true, isMobile: true,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'no-preference' });
  const report = { key, errors: [] };
  results.push(report);
  console.log(key);
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => report.errors.push(e.message));
  const sheet = page.locator('#for-you-sheet[open]');
  const handle = sheet.locator('.for-you-sheet-handle');
  const header = sheet.locator('.for-you-sheet-head');
  const body = sheet.locator('.for-you-sheet-body');
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
  const rect = () => sheet.boundingBox();
  const pause = () => sheet.evaluate(async el => {
    await Promise.all(el.getAnimations().map(a => a.finished));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const open = async () => {
    await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
    await sheet.locator('.for-you-list-row:visible').nth(4).waitFor();
    await pause();
    assert.equal(await sheet.evaluate(s => s.style.getPropertyValue('--for-you-sheet-height')), '');
  };
  try {
    const { origin } = await control({ method: 'ready' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    await open();
    report.open = await rect();
    const opening = report.open.height;
    const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    const tall = height - rem / 2;
    near(opening, .72 * height);
    near(report.open.y + opening, height);
    await shot('open');
    if (before) {
      assert.equal(await handle.count(), 0);
      return;
    }
    const check = async expanded => {
      await pause();
      assert.equal(await handle.getAttribute('aria-expanded'), String(expanded));
      assert.equal(await handle.getAttribute('aria-label'), expanded ? 'Make For you shorter' : 'Make For you taller');
      near((await rect()).height, expanded ? tall : opening);
    };
    await check(false);
    await header.evaluate(head => {
      window.presses = [];
      for (const kind of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
        window.addEventListener(kind, event => {
          if (event.buttons || event.type !== 'pointermove') window.presses.push([kind, event.target.className,
            event.pointerId, event.clientY, event.timeStamp, event.isTrusted, head.parentElement.clientHeight]);
        }, true);
      }
    });
    report.targets = await header.locator('button:visible').evaluateAll(buttons => buttons.map(b => {
      const { x, y, width, height } = b.getBoundingClientRect();
      return [b.className, width, height, b.contains(document.elementFromPoint(x + width / 2, y + height / 2))];
    }));
    assert.equal(report.targets.length, 3);
    for (const [, w, h, hit] of report.targets) assert.ok(w >= 44 && h >= 44 && hit);
    assert.equal(await header.evaluate(el => getComputedStyle(el).touchAction), 'none');
    assert.notEqual(await body.evaluate(el => getComputedStyle(el).touchAction), 'none');

    const point = async el => {
      const r = await el.boundingBox();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    };
    // Exercise browser pointer capture with actual touch in Chrome and a
    // pressed mouse in WebKit. Both engines use touch taps and native keys.
    const cdp = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
    const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
    async function drag(target, distance, { fast = false, cancel = false } = {}) {
      const start = await point(target), from = (await rect()).height;
      const end = { x: start.x, y: Math.round(start.y + distance) };
      if (cdp) {
        await touch('touchStart', start);
        await touch('touchMove', end);
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y);
      }
      if (!fast) {
        await page.waitForTimeout(130); // hold past the flick window
        near((await rect()).height, from - (end.y - start.y));
      }
      if (cdp) await touch(cancel ? 'touchCancel' : 'touchEnd');
      else {
        if (cancel) await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await page.mouse.up();
      }
    }
    for (let i = 0; i < 2; i++) {
      await drag(handle, -(tall - opening) * .7);
      await check(true);
      if (!i) {
        report.tall = await rect();
        await shot('tall');
      }
      await drag(header.locator('h2'), (tall - opening) * .8);
      await check(false);
    }
    await drag(handle, opening * .18); // a deliberate pull short of dismissal
    await check(false);
    await drag(handle, 40, { cancel: true });
    await check(false);
    await handle.tap();
    await check(true);
    await handle.press('Enter');
    await check(false);
    await handle.press('Space');
    report.motion = await sheet.evaluate(el => el.getAnimations().map(a => a.effect.getTiming().duration));
    assert.ok(report.motion.includes(300), 'the live unfold timing applies');
    await check(true);
    const visible = Math.round(height * .58);
    await sheet.evaluate((el, v) => el.style.setProperty('--vv-height', v + 'px'), visible);
    report.keyboard = await rect();
    near(report.keyboard.height, visible - rem / 2);
    near(report.keyboard.y + report.keyboard.height, visible);
    await shot('keyboard');
    await sheet.evaluate(el => el.style.removeProperty('--vv-height'));
    await check(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await handle.tap();
    assert.equal(await sheet.evaluate(el => el.getAnimations().length), 0);
    await check(false);
    const center = await point(body);
    if (cdp) {
      await touch('touchStart', center);
      for (let dy = 20; dy <= 100; dy += 20) await touch('touchMove', { x: center.x, y: center.y - dy });
      await touch('touchEnd');
    } else {
      // Mobile WebKit does not support wheel input.
      await body.locator('button:visible').first().press('PageDown');
    }
    report.scrolled = await body.evaluate(async el => {
      let still = 0;
      for (let i = 0; i < 100 && still < 4; i++) {
        const top = el.scrollTop;
        await new Promise(requestAnimationFrame);
        still = top && top === el.scrollTop ? still + 1 : 0;
      }
      return el.scrollTop;
    });
    assert.ok(report.scrolled > 0, 'native input scrolls the list');
    await check(false);
    await drag(handle, opening * .3);
    await sheet.waitFor({ state: 'hidden' });
    await open();
    await check(false);
    await drag(handle, 60, { fast: true });
    await sheet.waitFor({ state: 'hidden' });
    await open();
    await check(false);

    const field = sheet.getByRole('textbox', { name: 'Reply', exact: true });
    await sheet.getByRole('button', { name: 'Reply…', exact: true }).first().tap();
    await field.waitFor();
    await handle.tap();
    await field.focus();
    await sheet.evaluate((el, v) => el.style.setProperty('--vv-height', v + 'px'), visible);
    near((await rect()).height, visible - rem / 2);
    await sheet.evaluate(el => el.style.removeProperty('--vv-height'));
    await check(true);
    await handle.tap();
    await check(false);
    await field.focus();
    await page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        if (args[1] === 'readwrite') throw new DOMException('Fixture quota failure', 'QuotaExceededError');
        return transaction.apply(this, args);
      };
      window.restoreDevice = () => { IDBDatabase.prototype.transaction = transaction; };
    });
    const words = 'Please keep this reply.';
    await field.fill(words);
    const refused = page.waitForEvent('console', msg => msg.text().includes('Close: this device could not keep'));
    await drag(handle, opening * .3);
    await refused;
    await check(false);
    assert.equal(await field.inputValue(), words);
    await field.press('End');
    await field.press('!');
    assert.equal(await field.inputValue(), words + '!');
    await shot('refused');
    report.refused = true;
    await page.evaluate(() => window.restoreDevice());
    await sheet.locator('.for-you-sheet-close').tap();
    await sheet.waitFor({ state: 'hidden' });
    await open();
    await handle.tap();
    await check(true);
    await sheet.locator('.for-you-sheet-close').tap();
    await sheet.waitFor({ state: 'hidden' });
    await open();
    await check(false);
    await sheet.locator('.for-you-sheet-more').tap();
    await page.locator('.message-menu-list:visible').waitFor();
    await check(false);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.recent = await page.evaluate(() => window.presses?.slice(-14));
    await shot('failed');
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const height of [844, 667]) for (const look of ['black', 'paper']) {
    const key = [engine, height, look].join('-');
    if (!filter || filter === '--before' || key.includes(filter)) await exercise(height, look, key);
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2));
}
