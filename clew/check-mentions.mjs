// Exercise real fields and commands on a disposable topic in both engines.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const src = fileURLToPath(new URL('../', import.meta.url));
const [fixture, scratch, checkout = src] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_CONTROL } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', join(src, 'clew/check-mentions.py'), fixture, checkout, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const stopped = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function exercise(browser, width, surface, board) {
  const { origin, instance, own } = board;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390;
  const engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 520 : 900 }, hasTouch: phone, isMobile: phone });
  context.setDefaultTimeout(6000);
  const errors = [], posts = [], prepared = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  context.on('request', request => {
    if (request.url() !== origin + '/api/command') return;
    const command = request.postDataJSON();
    if (command.kind === 'submission.prepare') prepared.push(command.args.visible_reply?.body);
    if (['submission.prepare', 'message.send', 'message.post', 'message.edit'].includes(command.kind)) posts.push(command.kind);
  });
  let page = await context.newPage();
  try {
    // Narrow layouts offer a tab instead. Open the standalone view at
    // desktop width, then resize the actual child to the test viewport.
    if (surface === 'window' && phone) await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + '/clew/?topic=orchard&message=' + own);
    const reply = () => page.locator('#reply[data-journal=ready] textarea');
    await reply().waitFor();
    if (surface === 'window') {
      await frames(page);
      await page.locator('#thread-title:visible, #held-more:visible').first().press('Enter');
      await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
      [page] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
      await page.setViewportSize({ width, height: phone ? 520 : 900 });
      await reply().waitFor();
    }
    let field = reply();
    if (surface === 'new') {
      if (phone) await page.locator('#phone-nav [aria-controls=all-threads]').tap();
      await page.locator('#new-thread').click();
      field = page.locator('#reply textarea[aria-label="Write a new thread"]');
    } else if (surface === 'reader' || surface === 'edit') {
      const card = page.locator('.message-card[data-id="' + own + '"]');
      await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
      await page.keyboard.press('Shift+F10');
      await page.locator('[role=menu] [data-command=reader]').click();
      const room = page.locator('dialog.room[open]');
      field = room.locator('.room-side textarea');
      await field.waitFor();
      if (surface === 'edit') {
        await room.getByRole('button', { name: 'Edit', exact: true }).click();
        field = room.locator('textarea.message-edit-field');
      }
    } else if (surface === 'ask') {
      await page.locator('#topic-views [data-knowledge]').click();
      const panel = page.locator('#knowledge');
      await panel.locator('.wkr').filter({ hasText: 'North fence' }).click();
      await panel.locator('[data-key=add-Ask]').click();
      field = panel.locator('textarea');
    }
    await field.waitFor();
    if (surface === 'file') {
      await field.fill('Draft');
      await page.locator('#reply input[type=file]').setInputFiles({
        name: 'field.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic attachment'),
      });
      await page.locator('#reply .reply-files').getByText('field.txt · Ready', { exact: false }).waitFor({ state: 'attached' });
      await field.fill('@br');
      await page.getByRole('option').filter({ hasText: 'briar' }).first().waitFor();
      const release = Promise.withResolvers();
      const checking = page.waitForRequest(r => r.url() === origin + '/api/view' &&
        r.postDataJSON().name === 'workspace_members');
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON().name === 'workspace_members') {
          await release.promise;
        }
        await route.continue();
      });
      const finished = page.waitForResponse(r => r.url() === origin + '/api/view' &&
        r.request().postDataJSON().name === 'workspace_members');
      await page.keyboard.press('Enter');
      await page.keyboard.type('can you');
      await page.locator('#reply [data-send]').click();
      try {
        await checking;
        await page.getByRole('button', { name: 'Remove field.txt' }).click();
        await page.locator('#reply .reply-files:empty').waitFor({ state: 'attached' });
      } finally { release.resolve(); }
      await (await finished).finished();
      await frames(page);
      await field.press('End');
      await page.keyboard.type('?');
      assert.equal(await field.inputValue(), '@briar can you?');
      assert.deepEqual(posts, [], 'removing a file must cancel the waiting Send');
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ pass: true, engine, width, surface }));
      return;
    }
    if (surface === 'slow') {
      await field.fill('@br');
      await page.getByRole('option').filter({ hasText: 'briar' }).first().waitFor();
      const held = [], released = [];
      let early = false;
      await page.route('**/api/view', async route => {
        const { name } = route.request().postDataJSON();
        if (['topic', 'workspace_members'].includes(name) && !held.includes(name)) {
          held.push(name);
          await new Promise(resolve => setTimeout(resolve, 2000));
          if (posts.length) early = true;
          released.push(name);
        }
        await route.continue();
      });
      await page.keyboard.press('Enter');
      assert.equal(await field.inputValue(), '@briar ');
      await page.keyboard.type('can you');
      assert.equal(await field.inputValue(), '@briar can you');
      const sent = page.waitForResponse(response => response.url() === origin + '/api/command' &&
        response.request().postDataJSON().kind === 'message.send', { timeout: 12000 });
      await field.press('Meta+Enter');
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed');
      assert.deepEqual(released, ['topic', 'workspace_members']);
      assert.equal(early, false, 'Send must wait for both roster reads');
      assert.deepEqual(posts, ['submission.prepare', 'message.send']);
      assert.deepEqual(prepared, ['@briar can you']);
      host.stdin.write('sent ' + receipt.result.message_id + '\n');
      const saved = JSON.parse((await lines.next()).value);
      assert.equal(saved.body, '@briar can you');
      assert(saved.addressees.includes('briar'), JSON.stringify(saved));
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ pass: true, engine, width, surface, held, saved }));
      return;
    }
    await field.fill('Please ask ');
    await frames(page);
    const top = async () => Math.round((await field.boundingBox()).y);
    const focused = () => field.evaluate(el => el === document.activeElement);
    const before = await top();
    if (surface === 'widen') {
      // A paste can open below with room for one match but not six.
      await page.keyboard.insertText('@wo');
      const list = page.getByRole('listbox', { name: 'People to mention' });
      const rows = list.getByRole('option');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 1);
      assert(await list.evaluate(el => el.hasAttribute('data-below')));
      const open = await list.boundingBox();
      assert(open.y + 36 <= 900 && open.y + 216 > 900);
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      assert.equal(await rows.count(), 12);
      await page.keyboard.press('ArrowUp');
      await frames(page);
      const last = rows.last();
      assert.equal(await last.getAttribute('aria-selected'), 'true');
      assert(await list.evaluate(el => el.hasAttribute('data-below')));
      const menu = await list.boundingBox(), selected = await last.boundingBox();
      console.log(JSON.stringify({ engine, width, surface, before, menu, selected }));
      assert(Math.abs(await top() - before) <= 1);
      assert(selected.y >= menu.y - 1 && selected.y + selected.height <= menu.y + menu.height + 1);
      assert(selected.y + selected.height <= 901, 'last choice must fit in the viewport');
      assert.equal(menu.height, 36 * Math.floor((900 - menu.y) / 36));
      assert(await last.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
      }));
      if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface].join('-') + '.png') });
      await page.keyboard.press('Enter');
      assert.equal(await field.inputValue(), 'Please ask @owner ');
      assert(await focused());
      assert.deepEqual(errors, []);
      assert.deepEqual(posts, []);
      console.log(JSON.stringify({ pass: true, engine, width, surface }));
      return;
    }
    await page.keyboard.type('@');
    await frames(page);
    const list = page.getByRole('listbox', { name: 'People to mention' });
    const rows = list.getByRole('option');
    if (!CLEW_CONTROL) await rows.first().waitFor();
    const identifiers = await rows.evaluateAll(all => all.map(row => row.dataset.actorId));
    const first = ['ask', 'new'].includes(surface) ? 'amber' : 'worker';
    const visible = await top();
    console.log(JSON.stringify({ engine, surface, width, before, visible, identifiers, area: identifiers.length ? await list.boundingBox() : null }));
    if (CLEW_CONTROL) {
      assert.equal(identifiers.length, 0);
      assert.equal(await field.inputValue(), 'Please ask @');
      return;
    }
    assert.equal(identifiers.length, 12, 'twelve available names');
    assert.equal(identifiers[0], first);
    assert(!identifiers.includes('reader'));
    assert.deepEqual(identifiers.slice(1), identifiers.slice(1).sort());
    assert.equal(await list.locator('.message-face').count(), 12);
    const area = await list.boundingBox();
    const below = () => list.evaluate(el => el.hasAttribute('data-below'));
    const opensBelow = await below();
    const rect = await field.boundingBox();
    assert(area.y >= -1 && area.y + area.height <= (phone ? 520 : 900) + 1);
    assert(opensBelow ? area.y >= rect.y + rect.height - 1 : area.y + area.height <= visible + 1);
    if (!phone && ['ask', 'new', 'reader', 'edit'].includes(surface)) assert(opensBelow);
    assert.equal(area.height, phone ? 44 : 216);
    const edges = () => list.evaluate(el => [el.hasAttribute('data-left'), el.hasAttribute('data-right')]);
    if (phone) {
      assert.deepEqual(await edges(), [false, true]);
      assert(Math.abs((await rows.first().boundingBox()).x - rect.x) <= 1);
    }
    assert(await rows.first().evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'first choice must be reachable');
    assert(Math.abs(visible - before) <= 1, 'opening moved the line');
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface].join('-') + '.png') });
    await page.keyboard.type('am');
    assert.equal(await below(), opensBelow, 'filtering flipped the list');
    assert.equal(await rows.count(), 1);
    if (phone) assert.deepEqual(await edges(), [false, false]);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    assert.equal(await below(), opensBelow);
    await page.keyboard.press('ArrowUp');
    if (phone) assert.deepEqual(await edges(), [true, false]);
    const active = list.locator('[aria-selected=true]');
    assert.equal(await active.getAttribute('data-actor-id'), identifiers.at(-1));
    assert(await active.evaluate(row => {
      const r = row.getBoundingClientRect(), box = row.parentElement.getBoundingClientRect();
      return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    }), 'wraparound selection must scroll fully into view');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await active.getAttribute('data-actor-id'), identifiers[1]);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Escape');
    assert.equal(await list.count(), 0);
    assert(await focused());
    await frames(page);
    assert(Math.abs(await top() - before) <= 1, 'closing moved the line');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('@wo');
    await rows.first().waitFor();
    await page.keyboard.press('Enter');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), 'Please ask @worker ');
    await page.keyboard.type('@am');
    await rows.first().waitFor();
    await page.keyboard.press('Tab');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), 'Please ask @worker @amber ');
    await page.keyboard.type('@');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 12);
    if (phone) await rows.first().tap();
    else await rows.first().click();
    await list.waitFor({ state: 'hidden' });
    assert(await focused(), 'the first tap must leave focus in the editor');
    assert.equal(await field.inputValue(), 'Please ask @worker @amber @' + first + ' ');
    assert.equal(await list.count(), 0);
    if (surface === 'reply') {
      await field.fill('mail@wo');
      assert.equal(await list.count(), 0);
      await field.fill('Try @nobody-here');
      assert.equal(await list.count(), 0);
      await field.fill('Try @old, please');
      await field.evaluate(el => el.setSelectionRange(4, 8));
      await page.keyboard.type('@wo');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 1);
      await page.keyboard.press('Enter');
      await list.waitFor({ state: 'hidden' });
      assert.equal(await field.inputValue(), 'Try @worker, please');
      assert.equal(await field.evaluate(el => el.selectionStart), 11);
      await field.fill('@');
      await rows.first().waitFor();
      await page.keyboard.press('Escape');
      await page.keyboard.type('abc');
      assert.equal(await field.inputValue(), '@abc');
      assert.equal(await list.count(), 0);
    }
    assert.deepEqual(posts, [], 'picking a name submitted the draft');
    if (surface === 'reply') {
      await field.fill('Thanks @amber');
      await rows.first().waitFor();
      await field.press('Meta+Enter');
      await page.locator('.message-card').filter({ hasText: 'Thanks @amber' }).first().waitFor({ state: 'attached' });
      await page.getByText('Sent.', { exact: true }).waitFor();
      assert.deepEqual(posts, ['submission.prepare', 'message.send']);
      assert.deepEqual(prepared, ['Thanks @amber']);
      assert.equal(await field.inputValue(), '');
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ pass: true, engine, width, surface }));
  } catch (error) {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface, 'failure'].join('-') + '.png') }).catch(() => {});
    console.error({ engine, width, surface, errors, posts }, error.stack);
    throw error;
  } finally { await context.close(); }
}

try {
  let first = true, failed = 0;
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390, 1280]) {
        const surfaces = CLEW_CONTROL || width === 1280 ? ['reply'] : ['reply','new','reader','edit','ask','window','slow','file'];
        if (!CLEW_CONTROL && width !== 390) surfaces.push('widen');
        for (const surface of surfaces) {
          if (!first) host.stdin.write('fresh\n');
          first = false;
          const { value } = await lines.next();
          if (!value) throw Error('Disposable board failed to start');
          try { await exercise(browser, width, surface, JSON.parse(value)); }
          catch { failed++; }
        }
      }
    } finally { await browser.close(); }
  }
  assert.equal(failed, 0, 'mention cases failed');
} finally {
  host.stdin.end();
  await stopped;
}
