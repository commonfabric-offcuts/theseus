// Exercise the shipped editor, fold controls and commit feed on a private board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const script = fileURLToPath(new URL('check-fold-reply.py', import.meta.url));
const host = spawn('/usr/bin/python3', ['-IB', script, fixture, scratch, checkout], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const exit = once(host, 'exit');
async function read(command) {
  if (command) host.stdin.write(command + '\n');
  return JSON.parse((await lines.next()).value);
}

async function exercise(browser, width, { instance, origin, target }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone });
  const page = await context.newPage(), visit = watchPage(page);
  page.setDefaultTimeout(8500);
  const press = loc => phone ? loc.tap() : loc.click();
  const message = id => page.locator('.message-card[data-id="' + id + '"]');
  const card = message(target), row = card.locator('.message-fold'), note = page.locator('.fold-note');
  const reply = page.locator('#reply'), field = reply.locator('textarea');
  const state = () => reply.evaluate(el => {
    const f = el.querySelector('textarea');
    return [el.hasAttribute('data-writing'), el.dataset.replyTarget, el.querySelector('.reply-to strong').innerText,
      f.value, f.selectionStart, f.selectionEnd];
  });
  const menu = async command => {
    // Reach the bar without tapping the folded text, which itself opens the message.
    await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (phone) await card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    else await card.locator('.message-words').hover();
    await press(card.locator('.message-actions'));
    await press(page.locator('[role=menu] [data-command="' + command + '"]'));
  };
  const key = () => card.locator('.message-link').press('x');
  const check = async (folded, expected) => {
    assert.equal(await row.isVisible(), true, 'missing disclosure');
    assert.equal(await row.getAttribute('aria-expanded'), String(!folded));
    assert.equal((await card.getAttribute('data-fold-lines')) !== null, folded);
    assert.equal(await note.textContent(), '');
    assert.deepEqual(await state(), expected);
  };
  const refresh = async () => {
    const { arrival } = await read('arrival');
    await message(arrival).waitFor();
  };
  try {
    await visit.goto(origin + '/clew/?topic=orchard&message=' + target);
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await menu('reply');
    const draft = 'I can bring both crates at nine.';
    await field.fill(draft);
    await field.evaluate(el => el.setSelectionRange(11, 11));
    await field.press('x');
    assert.equal(await field.inputValue(), draft.slice(0, 11) + 'x' + draft.slice(11));
    await field.press('Backspace');
    const expected = [true, target, 'worker', draft, 11, 11];
    await check(false, expected);
    await refresh();
    await check(false, expected);
    for (const toggle of [key, () => menu('fold'), () => press(row)]) {
      await toggle();
      await check(true, expected);
      await refresh();
      await check(true, expected);
      if (toggle === key && CLEW_PICTURES) {
        await field.focus();
        await reply.evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
        await page.waitForFunction(id => {
          const visible = el => {
            const box = el.getBoundingClientRect();
            return box.height && box.top >= 0 && box.bottom <= innerHeight + 1;
          };
          return visible(document.querySelector('.message-card[data-id="' + id + '"] .message-bubble')) &&
            visible(document.querySelector('#reply .reply-box'));
        }, target);
        await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-reply.png') });
      }
      await toggle();
      await check(false, expected);
    }
    await press(row);
    await field.focus();
    await check(true, expected);
    const receipt = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().kind === 'message.send');
    await press(reply.locator('[data-send]'));
    const saved = await (await receipt).json();
    assert.equal(saved.status, 'committed', JSON.stringify(saved.error));
    await message(saved.result.message_id).waitFor();
    const after = [true, target, 'worker', '', 0, 0];
    await check(true, after);
    await key();
    await check(false, after);
    await key();
    await check(true, after);
    assert.deepEqual(await read('sent ' + saved.result.message_id), { reply_to: target, body: draft, addressees: ['worker'] });
    await field.press('Escape');
    await page.locator('#reply[data-writing]').waitFor({ state: 'detached' });
    await menu('reply');
    await field.fill('Second trip');
    const second = [true, target, 'worker', 'Second trip', 11, 11];
    await check(false, second);
    await press(row);
    await refresh();
    await check(true, second);
    const star = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().kind === 'message.star');
    await menu('star');
    const changed = await star;
    assert.equal(changed.request().postDataJSON().target.message_id, target);
    assert.equal((await changed.json()).status, 'committed');
    await row.waitFor({ state: 'detached' });
    await key();
    assert.equal(await note.textContent(), 'A starred message stays open');
    assert.equal(await card.getAttribute('data-fold-lines'), null);
    assert.deepEqual(await state(), second);
    assert.deepEqual(visit.failures(), []);
    console.log(engine, width, 'passed');
  } catch (error) {
    console.error(engine, width, await state(), await row.count(), await card.getAttribute('data-fold-lines'));
    await page.screenshot({ path: join(scratch, engine + '-' + width + '-failure.png') });
    throw error;
  } finally { await context.close(); }
}

let command;
try {
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) {
        await exercise(browser, width, await read(command));
        command = 'fresh';
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  assert.equal((await exit)[0], 0);
}
