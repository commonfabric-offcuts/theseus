import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_CHROME && AIM_PLAYWRIGHT_CORE);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-for-you.py', import.meta.url)), fixture, scratch, '--grouped', ...(checkout ? ['--checkout', checkout] : [])],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

// Keep the app's CSP intact. The browser driver can otherwise compile
// polling strings with eval, which is disabled on this page.
async function until(page, predicate, value, { timeout = 6500 } = {}) {
  const end = Date.now() + timeout;
  while (!await page.evaluate(predicate, value)) {
    if (Date.now() > end) throw Error('Condition not reached: ' + predicate);
    await page.waitForTimeout(30);
  }
}

async function check(browser, width, { origin, instance, ask, second: original, preview, followup, gate: second }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  const press = control => phone ? control.tap() : control.click();
  const errors = [], reads = [], all = [];
  page.on('pageerror', error => errors.push(error.message));
  const trigger = page.locator('#for-you'), dialog = page.locator('#for-you-dialog');
  const card = id => dialog.locator('.for-you-waiting article[data-message="' + id + '"]');
  const line = id => card(id).locator('..').locator('.for-you-line-button');
  const idle = () => dialog.locator('.for-you-content:not([aria-busy])').waitFor();
  const close = async () => {
    await press(dialog.locator('.for-you-close'));
    await dialog.waitFor({ state: 'detached' });
    if (phone && await page.locator('#reply [data-close]').isVisible())
      await press(page.locator('#reply [data-close]'));
  };
  const groups = dialog.locator('.for-you-group[data-outcome-id]');
  const counts = async expected => {
    const badge = await page.locator('#for-you-waiting').textContent();
    assert.equal(Number(badge), expected);
    assert.equal(await dialog.locator('h2#for-you-title').innerText(), 'For you' + (expected ? ' ' + expected : ''));
    const rail = await page.locator('#outcomes button[data-outcome]').evaluateAll(buttons =>
      buttons.map(b => [b.dataset.outcome, b.title, Number(b.lastChild.textContent)]).filter(row => row[2]));
    const shown = await groups.evaluateAll(nodes => nodes.map(n =>
      [n.dataset.outcomeId, n.querySelector('h3').textContent, Number(n.querySelector('.for-you-count').textContent)]));
    assert.equal(rail.reduce((n, row) => n + row[2], 0), expected);
    assert.deepEqual(shown.filter(row => row[2]), rail.sort((a, b) => Number(b[0] === 'w') - Number(a[0] === 'w')));
  };
  const picture = async state => {
    if (!CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(300); // allow the native tap highlight to fade
    await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, state].join('-') + '.png') });
  };
  let mode = 'hold', gate = Promise.withResolvers(), older = 0, globals = 0;
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      const send = body => route.fulfill({ json: { instance_id: instance, ...body } });
      if (name === 'workspaces') {
        if (mode === 'directory') await gate.promise;
        const response = await route.fetch(), result = await response.json();
        for (const row of result.items) if (row.id === 'w') row.title = 'Garden';
        return route.fulfill({ response, json: result });
      }
      if (mode === 'ready' && name === 'coming_up' || mode === 'revoked' && name === 'deliveries')
        return send({ error: { code: 'FORBIDDEN' } });
      if (mode === 'ready' && name === 'deliveries') return send({ items: [{
        id: 'old-delivery', state: 'pending', reasons: ['addressed'], recipient_id: 'reader',
        topic: { id: 'old-topic', title: 'Old delivery' },
        message: { id: preview, topic_id: 'old-topic', body: 'Do not reveal this old delivery.' },
      }] });
      if (name === 'deliveries') {
        if (args.cursor) { older++; return send({ items: [] }); }
        const response = await route.fetch(), result = await response.json();
        return send({ ...result, next_cursor: 'older' });
      }
      if (name !== 'for_you' || !args.window) return route.continue();
      reads.push(args.workspace_id ?? (args.cursor == null ? 'global' : 'next'));
      if (mode === 'empty' || mode === 'revoked') return send({ count: 0, items: [] });
      if (mode === 'directory') {
        const reef = all.find(row => row.workspace_id === 'w-reef');
        return send({ count: args.workspace_id ? 0 : 2, elsewhere: args.workspace_id ? 2 : 0,
          items: args.workspace_id ? [] : [all.find(row => row.wait.message_id === preview), reef] });
      }
      if (mode === 'ready') return send({ count: args.workspace_id ? 0 : 1,
        elsewhere: args.workspace_id ? 1 : 0, items: args.workspace_id ? [] : all.filter(r => r.wait.message_id === preview) });
      if (args.workspace_id) return route.continue();
      if (args.cursor == null) globals++;
      const response = await route.fetch(), result = await response.json();
      // Snapshot the first walk only. A live echo can queue a second walk.
      if (mode === 'hold' && globals === 1) all.push(...result.items);
      if (args.cursor != null) {
        if (mode === 'hold' || mode === 'late') {
          const delay = gate;
          await delay.promise;
          // An answer cancels the stale request before the wire can reply.
          try { return await route.fulfill({ response, json: result }); } catch { return; }
        }
        if (mode === 'fail') return send({ error: { code: 'STALE_CURSOR' } });
        if (mode === 'drift' && globals === 1) result.count--;
      }
      return route.fulfill({ response, json: result });
    });
    await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await until(page, () => document.querySelector('#for-you-waiting').textContent.trim() === '12');
    await press(trigger);
    await card(ask).waitFor();
    assert.equal(await groups.count(), 1);
    await press(card(ask).getByRole('button', { name: 'Answer in your own words' }));
    const box = card(ask).getByRole('textbox', { name: 'Write a reply' });
    await box.fill('Keep my question');
    await box.evaluate(el => { window.kept = el; el.setSelectionRange(2, 6); });
    const before = (await box.boundingBox()).y;
    await until(page, () => Boolean(window.kept));
    gate.resolve();
    await idle();
    assert.deepEqual(reads.slice(0, 3), ['w', 'global', 'next']);
    mode = 'normal';
    assert.equal(all.length, 12);
    assert.equal(await groups.count(), 4);
    assert.equal(await dialog.locator('.for-you-line-button:visible').count(), 11);
    assert.equal(await dialog.locator('.for-you-line-button:visible time').count(), 11);
    assert.equal(await line(preview).locator('.for-you-label').innerText(), 'Ready');
    assert.equal(await line(second).locator('.for-you-label').innerText(), 'Ask');
    assert(await box.evaluate(el => window.kept === el && el === document.activeElement &&
      el.selectionStart === 2 && el.selectionEnd === 6 && el.value === 'Keep my question'));
    assert(Math.abs((await box.boundingBox()).y - before) <= 1);
    for (const area of await groups.all()) {
      const id = await area.getAttribute('data-outcome-id');
      assert.deepEqual(await area.locator('article[data-message]').evaluateAll(nodes => nodes.map(n => n.dataset.message)),
        all.filter(r => r.workspace_id === id).reverse().map(r => r.wait.message_id));
    }
    await counts(12);
    assert.equal(older, 0);
    await press(dialog.getByRole('button', { name: 'Show older messages' }));
    await idle();
    assert.equal(older, 1);
    await press(line(second));
    await line(ask).press('Enter');
    assert.equal(await box.inputValue(), 'Keep my question');
    await press(dialog.locator('.for-you-close'));
    await dialog.waitFor({ state: 'detached' });
    await until(page, () => document.querySelector('#reply textarea')?.value === 'Keep my question');
    if (phone) await press(page.locator('#reply [data-close]'));
    await press(trigger);
    await idle();
    await picture('twelve');
    await press(line(second));
    await card(second).waitFor();
    assert.equal(await dialog.locator('.for-you-waiting article[data-message]:visible').count(), 1);
    await picture('opened');
    await close();
    mode = 'fail';
    await press(trigger);
    await idle();
    await card(ask).waitFor();
    const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor();
    await press(dialog.getByRole('button', { name: 'Show older messages' }));
    await idle();
    assert(await retry.isVisible());
    mode = 'drift';
    globals = 0;
    await press(retry);
    await idle();
    assert.equal(globals, 2);
    await counts(12);
    await close();
    mode = 'ready';
    await press(trigger);
    await idle();
    await card(preview).waitFor();
    await counts(1);
    // The hidden duplicate must not reappear if Ready goes away while
    // the permissions check on its old delivery fails.
    await retry.waitFor();
    mode = 'revoked';
    if (phone) await press(retry);
    else {
      // A refresh during pointerdown must not remove the target until
      // activation finishes, or leave a withdrawn card open afterwards.
      await card(preview).locator('h4').hover();
      await page.mouse.down();
      await retry.press('Enter');
      await idle();
      assert(await card(preview).isVisible());
      await page.mouse.up();
    }
    await idle();
    await retry.waitFor();
    await card(preview).waitFor({ state: 'detached' });
    await counts(0);
    assert.equal(await dialog.locator('.for-you-new-row').count(), 0);
    await close();
    mode = 'late';
    gate = Promise.withResolvers();
    const next = page.waitForRequest(req => req.url() === origin + '/api/view' &&
      req.postDataJSON().name === 'for_you' && req.postDataJSON().args.cursor != null);
    await press(trigger);
    await next;
    await card(ask).waitFor();
    mode = 'normal';
    await press(card(ask).getByRole('button', { name: 'South wall' }));
    await dialog.getByText('Answered', { exact: true }).waitFor();
    assert(await line(second).evaluate(el => el === document.activeElement));
    gate.resolve();
    await idle();
    await counts(11);
    assert.equal(await card(ask).count(), 0);
    await picture('answered');
    await press(line(followup));
    await press(card(followup).getByRole('button', { name: 'Yes', exact: true }));
    await card(followup).waitFor({ state: 'detached' });
    await line(original).waitFor();
    await idle();
    await counts(11);
    assert.equal(await dialog.locator('.for-you-waiting article[data-message]').count(), 11);
    assert.equal(await dialog.locator('.for-you-done').count(), 2);
    await close();
    mode = 'empty';
    await press(trigger);
    await idle();
    assert.equal(await dialog.locator('.for-you-done').count(), 0);
    await dialog.getByText('Nothing waiting for you', { exact: true }).waitFor();
    await counts(0);
    await picture('empty');
    await close();
    if (!phone) {
      // The directory chooses the fallback even when it arrives after
      // the global rows. Reef is first on the wire after reversal.
      mode = 'directory';
      gate = Promise.withResolvers();
      await page.reload();
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await press(trigger);
      await idle();
      assert.equal(await groups.count(), 2);
      assert.equal(await groups.first().getAttribute('data-outcome-id'), 'w-reef');
      gate.resolve();
      await card(preview).waitFor();
      assert.equal(await groups.first().getAttribute('data-outcome-id'), 'w-elsewhere');
      await counts(2);
      assert.equal(await dialog.locator('.for-you-waiting article[data-message]:visible').count(), 1);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, phone, groups: 4, total: 12, reads, older }));
  } catch (error) {
    console.error({ engine, width, mode, reads, errors, text: await dialog.allInnerTexts() });
    throw error;
  } finally {
    gate.resolve();
    await page.close();
  }
}

try {
  let first = true;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280]) {
        if (!first) host.stdin.write('fresh\n');
        first = false;
        const { done, value } = await lines.next();
        assert(!done, 'Disposable fixture did not start');
        await check(browser, width, JSON.parse(value));
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await exited;
}
