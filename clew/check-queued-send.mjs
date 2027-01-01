// Real editor and receipts on one fresh loopback board per case. Pause only
// the selected transport, so no real clipboard or personal data is involved.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';
import { paste } from './check-paste.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_ROSTER, CLEW_CONTROL, CLEW_CASES } = process.env;
assert(AIM_CHROME.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const seed = CLEW_ROSTER ? ['check-mentions.py', fixture, checkout, scratch] :
  ['check-for-you.py', fixture, scratch, '--checkout', checkout];
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL(seed[0], import.meta.url)), ...seed.slice(1)],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const exit = once(host, 'exit');
let fresh = false;

async function exercise(browser, width, scenario) {
  if (fresh) host.stdin.write('fresh\n');
  fresh = true;
  const { origin, instance, ask, own } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, reducedMotion: scenario === 'alone' ? 'reduce' : 'no-preference' });
  const page = await context.newPage(), visit = watchPage(page);
  page.setDefaultTimeout(9500);
  const press = loc => phone ? loc.tap() : loc.click();
  const root = page.locator(scenario === 'reader' ? 'dialog.room[open] .room-slot :is(#reply, .room-writer)' :
    scenario === 'for-you' ? '.for-you-write' : '#reply');
  const field = root.locator('textarea'), send = root.locator('[data-send]'), status = root.locator('[role=status]');
  const shot = async name => {
    if (!CLEW_PICTURES) return;
    await root.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: CLEW_PICTURES + '/' + [engine, width, name].join('-') + '.png' });
  };
  const command = origin + '/api/command', prepared = [], sent = [], uploaded = [];
  page.on('request', req => {
    if (req.url() !== command) return;
    const op = req.postDataJSON();
    if (op.kind === 'submission.prepare') prepared.push(op.args.visible_reply ?? op.args.saved_reply);
    if (op.kind === 'message.send') sent.push(op.operation_id);
  });
  page.on('response', async response => {
    if (response.url() === origin + '/api/media/upload' && response.ok()) {
      const result = await response.json().catch(() => null);
      if (result?.status === 'committed') uploaded.push(result.result);
    }
  });
  const none = () => { assert.equal(prepared.length, 0); assert.equal(sent.length, 0); };
  const release = key => page.evaluate(key => window[key](), key);
  const words = scenario === 'alone' ? '' : CLEW_ROSTER ? '@briar can you' : 'Here are the trees along the south wall.';
  try {
    await visit.goto(origin + '/clew/?topic=orchard' + (scenario === 'new' ? '' : '&message=' + (ask ?? own)));
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    if (scenario === 'new') {
      if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
      await press(page.getByRole('button', { name: 'New thread', exact: true }));
      await page.getByRole('textbox', { name: 'Write a new thread' }).waitFor();
    } else if (scenario === 'reader') {
      await page.locator('.message-card[data-id="' + ask + '"]').evaluate(el => { el.tabIndex = -1; el.focus(); });
      await page.keyboard.press('Shift+F10');
      await press(page.locator('[role=menu] [data-command=reader]'));
    } else if (scenario === 'for-you') {
      await press(page.locator('#for-you'));
      await press(page.locator('article[data-message="' + ask + '"]').getByRole('button', { name: 'Answer in your own words' }));
    }
    await field.waitFor();
    if (CLEW_ROSTER) {
      await field.fill('@br');
      await page.getByRole('option').filter({ hasText: 'briar' }).first().waitFor();
      await page.evaluate(() => {
        const fetch = window.fetch.bind(window);
        window.fetch = async (url, options) => {
          if (url === '/api/view' && JSON.parse(options.body).name === 'workspace_members' && !window.roster) {
            await new Promise(resolve => { window.roster = resolve; });
            const response = await fetch(url, options);
            window.checked = true;
            return response;
          }
          return fetch(url, options);
        };
      });
      await page.keyboard.press('Enter');
      await page.keyboard.type('can you');
      await page.waitForFunction(() => Boolean(window.roster));
    } else if (scenario === 'undo') {
      // Seed an existing draft outside native Undo. WebKit can group fill
      // with the next keystroke and Chromium splits typing at whitespace.
      await field.focus();
      await field.evaluate((el, text) => {
        el.value = text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, words);
    } else if (words) await field.fill(words);
    else await press(field);
    assert.equal(await field.inputValue(), words);
    await field.evaluate((el, scenario) => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        if (url === '/api/media/upload' && !window.transfer) {
          if (scenario.startsWith('reload')) {
            const response = await fetch(url, options);
            window.recorded = (await response.clone().json()).status === 'committed';
          }
          await new Promise(resolve => { window.transfer = resolve; });
          if (scenario.startsWith('failure')) throw new TypeError('Synthetic interrupted upload');
        }
        return fetch(url, options);
      };
      const button = el.closest('.reply-box').querySelector('[data-send]');
      const activated = event => event.type === 'click' || event.key === 'Enter';
      const start = event => { if (activated(event)) window.queuedStarted ??= performance.now(); };
      const end = event => {
        if (!activated(event) || window.first) return;
        const { width } = button.getBoundingClientRect();
        window.first = { elapsed: performance.now() - window.queuedStarted, label: button.textContent,
          width, focused: document.activeElement === el,
          animation: getComputedStyle(button, '::before').animationName };
      };
      for (const [control, event] of [[el, 'keydown'], [button, 'click']]) {
        control.addEventListener(event, start, { capture: true });
        control.addEventListener(event, end);
      }
    }, scenario);
    const before = await send.evaluate(el => el.getBoundingClientRect().width);
    await paste(field);
    if (scenario === 'two') await paste(field, 'picture', 'meadow.png');
    if (CLEW_CONTROL) {
      assert(await send.isDisabled());
      await field.press('Meta+Enter');
      none();
      console.log(JSON.stringify({ engine, width, scenario, disabled: true }));
      return;
    }
    if (['alone', 'reader', 'new', 'for-you'].includes(scenario)) await press(send);
    else await field.press('Meta+Enter');
    const first = await page.evaluate(() => window.first);
    assert.equal(first.label, 'Sending…');
    assert(first.elapsed < 100);
    assert.equal(first.width, before);
    assert(first.focused);
    assert.equal(first.animation, scenario === 'alone' ? 'none' : 'reply-spin');
    assert(await field.isEditable());
    await field.press('Meta+Enter');
    await press(send);
    await page.waitForFunction(() => Boolean(window.transfer));
    none();
    const ready = root.getByText('orchard.png · Ready', { exact: true });
    const remove = root.getByRole('button', { name: 'Remove orchard.png' });
    const result = { engine, width, scenario, first };
    if (scenario === 'reply' || scenario === 'two') {
      await status.filter({ hasText: scenario === 'two' ? 'Sends when your pictures are ready' :
        'Sends when your picture is ready' }).waitFor();
      if (scenario === 'reply') {
        await shot('waiting');
        await page.waitForFunction(() => performance.now() - window.queuedStarted >= 5000);
        none();
      }
    }
    if (scenario.startsWith('reload')) {
      // Recover a visibly queued draft after publication, with its receipt
      // still withheld. Reload alone must never resume the intent to send.
      await status.filter({ hasText: 'Sends when your picture is ready' }).waitFor();
      assert(await page.evaluate(() => window.recorded));
      none();
      await page.addInitScript(() => {
        const fetch = window.fetch.bind(window);
        window.fetch = async (url, options) => {
          if (url === '/api/view' && JSON.parse(options.body).name === 'operation' && !window.lookup) {
            await new Promise(resolve => { window.lookup = resolve; });
            const response = await fetch(url, options);
            window.lookedUp = true;
            return response;
          }
          return fetch(url, options);
        };
      });
      await visit.reload();
      await page.waitForFunction(() => Boolean(window.lookup));
      await root.getByText(/Checking the picture…/).first().waitFor();
      assert(await remove.isEnabled());
      assert(await send.isDisabled());
      if (scenario === 'reload-remove') {
        await press(remove);
        await remove.waitFor({ state: 'detached' });
      } else await shot('checking');
      await release('lookup');
      await page.waitForFunction(() => window.lookedUp);
      if (scenario === 'reload-remove') {
        await page.waitForTimeout(300);
        assert.equal(await root.locator('.reply-files > div').count(), 0);
      } else {
        await ready.waitFor();
        await shot('ready');
      }
      assert.equal(await field.inputValue(), words);
      assert(await send.isEnabled());
      none();
    } else if (scenario.startsWith('failure')) {
      await release('transfer');
      await root.getByText(/Couldn’t upload your picture./).first().waitFor();
      const retry = root.getByRole('button', { name: 'Try again orchard.png' });
      assert(await retry.isEnabled());
      assert(await remove.isEnabled());
      assert.equal(await field.inputValue(), words);
      assert(await send.isDisabled());
      if (scenario === 'failure') {
        await shot('failed');
        await press(retry);
        await ready.waitFor();
      } else await press(remove);
      await root.locator('[data-send]:enabled').waitFor();
      none();
    } else if (['edit', 'undo', 'recipients', 'close', 'add', 'remove'].includes(scenario)) {
      if (scenario === 'close') await press(root.locator('[data-close]'));
      else if (scenario === 'add') await paste(field);
      else if (scenario === 'remove') await press(remove);
      else if (scenario === 'recipients') { await field.fill('@fern can you'); await field.fill(words); }
      else if (scenario === 'undo') {
        await page.keyboard.type('x');
        assert.equal(await field.inputValue(), words + 'x');
        await field.press('Meta+z');
        assert.equal(await field.inputValue(), words);
      } else await page.keyboard.type(' More');
      await status.filter({ hasText: 'Not sent. Press Send when you’re ready.' }).waitFor({ state: 'attached' });
      assert.equal(await send.getAttribute('aria-busy'), null);
      if (scenario === 'edit') await shot('stopped');
      if (CLEW_ROSTER) await release('roster');
      await release('transfer');
      if (scenario !== 'remove') await ready.last().waitFor({ state: 'attached' });
      await page.waitForTimeout(300);
      none();
    } else {
      const receipt = page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === 'message.send');
      if (scenario === 'roster-first') {
        await release('roster');
        await page.waitForFunction(() => window.checked);
        await page.waitForTimeout(100);
        none();
      }
      await release('transfer');
      if (scenario === 'upload-first') {
        await ready.waitFor();
        assert.equal(await send.textContent(), 'Sending…');
        none();
        await release('roster');
      }
      const saved = await (await receipt).json();
      assert.equal(saved.status, 'committed', JSON.stringify(saved.error));
      if (CLEW_ROSTER) {
        host.stdin.write('sent ' + saved.result.message_id + '\n');
        const message = JSON.parse((await lines.next()).value);
        assert(message.addressees.includes('briar'));
        assert.equal(message.body, words);
      }
      await page.waitForFunction(() => ![...document.querySelectorAll('.reply-box textarea')].some(el =>
        el.value || el.closest('.reply-box').querySelector('.reply-files > div')));
      assert.equal(prepared.length, 1);
      assert.equal(sent.length, 1);
      assert.equal(prepared[0].body, words);
      assert.equal(uploaded.length, scenario === 'two' ? 2 : 1);
      const files = prepared[0].attachments.map(file => uploaded.find(result => result.media_id === file.id)?.name);
      assert.deepEqual(files, scenario === 'two' ? ['orchard.png', 'meadow.png'] : ['orchard.png']);
    }
    console.log(JSON.stringify({ ...result, prepares: prepared.length, sends: sent.length, uploaded: uploaded.length }));
  } catch (error) {
    console.error({ engine, width, scenario, prepared: prepared.length, sent: sent.length,
      files: await root.locator('.reply-files').allTextContents(), status: await status.allTextContents() });
    throw error;
  } finally {
    await context.close();
    assert.deepEqual(visit.failures(), []);
  }
}

const scenarios = CLEW_CASES?.split(',') ?? (CLEW_ROSTER ? ['roster-first', 'upload-first', 'recipients'] :
  CLEW_CONTROL ? ['reply', 'alone'] : ['reply', 'alone', 'two', 'new', 'reader', 'for-you', 'edit', 'undo', 'add',
    'remove', 'close', 'failure', 'failure-remove', 'reload', 'reload-remove']);
let failures = 0;
try {
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280]) for (const scenario of scenarios) {
        try { await exercise(browser, width, scenario); }
        catch (error) { console.error(error); failures++; }
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  assert.equal((await exit)[0], 0);
}
assert.equal(failures, 0);
