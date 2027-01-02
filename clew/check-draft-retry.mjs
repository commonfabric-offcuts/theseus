// Two browsers, a disposable board, and a blocked or delayed draft store.
// Ask choices and replies use actual Core commands and receipts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const [scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const fixture = fileURLToPath(new URL('read-fixture.py', import.meta.url));
assert(scratch);
const line = "Drafts can't be saved in this browser right now, so writing is off.";

async function check(page, engine, width, origin, choice, nextAsk) {
  const phone = width === 390, errors = [], writes = [];
  const press = el => phone ? el.tap() : el.click();
  const box = page.locator('#reply'), input = box.locator('textarea');
  const retry = box.getByRole('button', { name: 'Retry', exact: true });
  const capture = async stage => {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, stage].join('-') + '.png') });
  };
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', r => {
    if (r.url() === origin + '/api/command') writes.push(r.postDataJSON());
  });
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    window.opens = 0;
    window.mode = 'blocked';
    IDBFactory.prototype.open = function (name, ...args) {
      if (name !== 'aim-next-pending' || window.mode === 'allow') return open.call(this, name, ...args);
      window.opens++;
      const request = { error: new DOMException('Raw browser failure', 'UnknownError') };
      if (window.mode === 'hold') window.failOpen = () => request.onerror();
      else queueMicrotask(() => request.onerror());
      return request;
    };
  });
  const ready = topic => page.locator('#clew[data-topic="' + topic + '"] #reply[data-journal=unavailable]').waitFor();
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const waitForBox = async () => {
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await frames();
    assert(await input.evaluate(el => el === document.activeElement));
  };
  const change = async topic => {
    if (phone) await press(page.locator('#phone-nav [aria-controls=topic-panel]'));
    await press(page.locator('#outline a[data-topic-id="' + topic + '"]'));
  };
  await page.goto(origin + '/clew/?topic=nursery');
  await ready('nursery');
  assert((await box.textContent()).includes(line), await box.textContent());
  await page.evaluate(() => document.fonts.ready);
  const fold = page.locator('#messages button.stack-run').first();
  await press(fold);
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  await press(fold);
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  const card = id => page.locator('.message-card[data-id="' + id + '"]');
  const ask = id => page.locator('#ask-' + id);
  await press(ask(choice).getByRole('button', { name: 'East', exact: true }));
  await card(choice).getByText('You chose East').waitFor();
  assert.deepEqual(writes.filter(r => r.kind === 'message.choose').map(r => r.target.message_id), [choice]);
  assert.equal(await page.evaluate(() => window.opens), 1);
  const written = await nextAsk();
  await press(ask(written).getByText('Answer in your own words'));
  await retry.waitFor();
  assert(await retry.evaluate(el => el === document.activeElement));
  const style = await box.evaluate(el => {
    const notice = el.querySelector('[role=status]');
    const css = getComputedStyle(notice);
    const rect = el.querySelector('button').getBoundingClientRect();
    const probe = document.createElement('span');
    probe.style.color = 'var(--read)';
    el.append(probe);
    const read = getComputedStyle(probe).color;
    probe.remove();
    return [css.fontSize, css.color, read,
      rect.height, rect.width, rect.bottom <= innerHeight, document.documentElement.scrollWidth <= innerWidth];
  });
  assert.equal(style[0], phone ? '16px' : '15px');
  assert.equal(style[1], style[2]);
  assert(style[5] && style[6]);
  if (phone) assert(style[3] >= 44 && style[4] >= 44);
  await capture('unavailable');
  const place = () => card(written).evaluate(el => el.getBoundingClientRect().top);
  const top = await place();
  await page.evaluate(() => { window.mode = 'hold'; });
  await press(retry);
  await page.waitForFunction(() => window.failOpen !== undefined);
  const trying = box.getByRole('button', { name: 'Trying…' });
  assert(await trying.isDisabled());
  await trying.evaluate(el => el.click());
  await capture('trying');
  assert.equal(await place(), top, 'Trying changed the reading position');
  assert.equal(await page.evaluate(() => window.opens), 2);
  await page.evaluate(() => window.failOpen());
  await retry.waitFor();
  assert.equal(await box.getByRole('status').textContent(), line);
  assert.equal(await place(), top);
  await page.evaluate(() => { window.mode = 'allow'; });
  await press(retry);
  await waitForBox();
  assert.equal(await box.getAttribute('data-reply-target'), written);
  const movement = (await place()) - top;
  assert.equal(movement, 0);
  await capture('recovered');
  await input.fill('Plant near the gate.');
  await press(box.locator('[data-send]'));
  await card(written).getByText('You answered', { exact: true }).waitFor();

  // Another visit must request its own lease. A new thread may recover in place.
  await page.evaluate(() => { window.mode = 'blocked'; });
  await change('garden');
  await ready('garden');
  const start = page.getByRole('button', { name: 'New thread', exact: true });
  if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
  await press(start);
  await page.locator('#clew[data-new-thread] #reply[data-journal=unavailable]').waitFor();
  assert.equal(await box.getByRole('status').textContent(), line);
  const close = box.getByRole('button', { name: 'Close', exact: true });
  assert(await close.isVisible());
  await capture('new-thread');
  await page.evaluate(() => { window.mode = 'allow'; });
  await press(retry);
  await waitForBox();
  assert.equal(await input.getAttribute('aria-label'), 'Write a new thread');
  await press(box.locator('[data-close]'));
  await page.locator('#clew:not([data-new-thread]) #reply[data-journal=ready]').waitFor();

  // Only failure to open the journal should replace the underlying error.
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'topic_opening' || args.topic_id !== 'garden') return route.continue();
    const response = await route.fetch(), data = await response.json();
    data.editor.source_available = false;
    await route.fulfill({ response, json: data });
  });
  await change('nursery');
  await page.locator('#clew[data-topic=nursery] #reply[data-journal=ready]').waitFor();
  await change('garden');
  await page.locator('#clew[data-topic=garden] #reply[data-journal=ready]').waitFor();
  if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
  await press(start);
  await ready('garden');
  assert.equal(await box.getByRole('status').textContent(), 'Could not confirm the reply destination.');
  await page.unrouteAll({ behavior: 'wait' });
  await press(retry);
  await waitForBox();
  assert.equal(await input.getAttribute('aria-label'), 'Write a new thread');

  // Close returns to the ordinary reply. Verify a fresh failed visit can
  // recover its selected public message without an Ask or a reload.
  await press(box.locator('[data-close]'));
  await page.locator('#clew:not([data-new-thread]) #reply[data-journal=ready]').waitFor();
  await page.evaluate(() => { window.mode = 'blocked'; });
  await change('nursery');
  await ready('nursery');
  await page.evaluate(() => { window.mode = 'allow'; });
  await press(retry);
  await waitForBox();
  assert.equal(await input.getAttribute('aria-label'), 'Write a reply');
  assert(await box.getAttribute('data-reply-target'));

  // A delayed failure from a previous visit must leave the new field alone.
  await page.evaluate(() => { window.mode = 'blocked'; delete window.failOpen; });
  await change('garden');
  await ready('garden');
  await page.evaluate(() => { window.mode = 'hold'; });
  await press(retry);
  await page.waitForFunction(() => window.failOpen !== undefined);
  await page.evaluate(() => { window.mode = 'allow'; });
  await change('nursery');
  await page.locator('#clew[data-topic=nursery] #reply[data-journal=ready] textarea').waitFor();
  await input.fill('Keep this draft.');
  await page.evaluate(() => window.failOpen());
  await frames();
  assert.equal(await input.inputValue(), 'Keep this draft.');
  assert.equal(await box.getAttribute('data-journal'), 'ready');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ engine, width, style, choice: true, replied: true, failedRetry: true,
    recovered: true, newThread: true, otherError: true, plainReply: true, lateFailure: true, drift: movement }));
}

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1440, 390]) {
      const child = spawn('/usr/bin/python3', ['-IB', fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
      const exit = once(child, 'exit');
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const read = async () => JSON.parse((await lines.next()).value);
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
        hasTouch: width === 390, isMobile: width === 390 });
      try {
        const { origin } = await read();
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        child.stdin.write('drafts\n');
        await check(page, engine.name(), width, origin, await read(), () => {
          child.stdin.write('next-ask\n');
          return read();
        });
      } finally {
        await page.close();
        child.stdin.end();
        assert.equal((await exit)[0], 0);
      }
    }
  } finally { await browser.close(); }
}
