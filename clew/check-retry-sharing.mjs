// A failed initial draft open still counts for opening timing. After a
// successful Retry both Reader and For you must see the recovered writer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', join(checkout, 'clew/check-for-you.py'), fixture, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function check(page, { origin, ask }, width) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    let denied = false;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name !== 'aim-next-pending' || denied) return open.call(this, name, ...args);
      denied = true;
      const request = { error: new DOMException('Unavailable', 'UnknownError') };
      queueMicrotask(() => request.onerror());
      return request;
    };
  });
  await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
  await page.locator('#reply[data-journal=unavailable] [data-retry]').click();
  const field = page.locator('#reply[data-journal=ready] textarea');
  await field.fill('From Retry.');
  const card = page.locator('#messages [data-id="' + ask + '"].message-card');
  const room = page.locator('dialog.room[open]');
  const trigger = page.locator('#for-you'), overlay = page.locator('#for-you-dialog');
  for (let n = 1; n <= 2; ++n) {
    await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    await page.locator('[role=menu] [data-command=reader]').click();
    const reader = room.locator('.room-side textarea');
    await reader.waitFor().catch(async error => { console.error(await room.locator('.room-slot').textContent()); throw error; });
    assert.equal(await reader.inputValue(), n === 1 ? 'From Retry.' : 'From For you 1.');
    await reader.fill('From Reader ' + n + '.');
    await room.locator('.room-back').click();
    await room.waitFor({ state: 'detached' });
    if (width === 390 && !await trigger.isVisible()) await page.locator('#reply [data-close]').click();
    await trigger.click();
    const row = overlay.locator('article[data-message="' + ask + '"]');
    await row.getByRole('button', { name: 'Answer in your own words' }).click();
    const answer = row.getByRole('textbox', { name: 'Write a reply' });
    await answer.waitFor();
    assert.equal(await answer.inputValue(), 'From Reader ' + n + '.');
    await answer.fill('From For you ' + n + '.');
    await overlay.getByRole('button', { name: 'Close For you' }).click();
    await overlay.waitFor({ state: 'detached' });
    await page.waitForFunction(text => document.querySelector('#reply textarea')?.value === text, 'From For you ' + n + '.');
  }
  if (width === 1440) {
    // The thread has one writer even when an Ask remains on the parent.
    await page.locator('#thread-title:visible, #held-more:visible').press('Enter');
    await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await page.locator('#show-window').waitFor();
    const moved = child.locator('#reply[data-journal=ready] textarea');
    assert.equal(await moved.inputValue(), 'From For you 2.');
    await moved.fill('Edited in its own window.');
    assert(await child.locator('#for-you').isHidden());
    assert(await child.locator('#clew-search').isHidden());
    await child.keyboard.press('Meta+k');
    assert.equal(await child.locator('dialog[open]').count(), 0);
    await trigger.click();
    const row = overlay.locator('article[data-message="' + ask + '"]');
    await row.getByRole('button', { name: 'Answer in your own words' }).click();
    await row.getByText('This thread is open in another window.', { exact: true }).waitFor();
    assert.equal(await row.locator('textarea').count(), 0);
    await overlay.getByRole('button', { name: 'Close For you' }).click();
    await child.locator('#bring-back').click();
    await page.waitForFunction(() => document.querySelector('#reply textarea')?.value === 'Edited in its own window.');
  }
  assert.deepEqual(errors, []);
}
try {
  const data = JSON.parse((await lines.next()).value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) {
        const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390 });
        try {
          await check(page, data, width);
          console.log(engine.name(), width, 'Retry → Reader → For you → reply twice');
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  assert.equal((await ended)[0], 0);
}
