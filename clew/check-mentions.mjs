// Exercise real fields and commands on a disposable topic in both engines.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { watchPage } from './check-page-errors.mjs';

const src = fileURLToPath(new URL('../', import.meta.url));
const keys = process.argv.includes('--writing-keys');
const [fixture, scratch, checkout = src] = process.argv.slice(2).filter(arg => arg !== '--writing-keys');
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_CONTROL } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', join(src, 'clew/check-mentions.py'), fixture, checkout, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const stopped = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function openNewThread(page) {
  if (page.viewportSize().width === 390) await page.locator('#phone-nav [aria-controls=all-threads]').tap();
  await page.locator('#new-thread').click();
}

async function openReader(page, own) {
  const card = page.locator('.message-card[data-id="' + own + '"]');
  await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
  await page.keyboard.press('Shift+F10');
  await page.locator('[role=menu] [data-command=reader]').click();
  return page.locator('dialog.room[open]');
}

async function checkWritingKeys(page, field, surface, mac, own, watch) {
  const body = 'First\nTwo words here\nLast';
  const caret = body.indexOf(' here');
  const place = () => field.evaluate((el, at) => el.setSelectionRange(at, at), caret);
  const selection = () => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
  await field.fill(body);
  await place();
  if (!mac) {
    // The host OS still owns the native binding. Clew must leave Ctrl-A
    // to the browser when the field was mounted on a non-Mac platform.
    await field.evaluate(el => window.addEventListener('keydown', event => {
      if (event.ctrlKey && event.key === 'a') el.dataset.selectAll = String(!event.defaultPrevented);
    }));
    await field.press('Control+a');
    assert.equal(await field.getAttribute('data-select-all'), 'true');
    assert.equal(await field.inputValue(), body);
    return;
  }
  await field.press('Control+a');
  assert.deepEqual(await selection(), [6, 6]);
  await field.press('Control+e');
  assert.deepEqual(await selection(), [20, 20]);
  for (const [key, expected] of [
    ['Control+w', 'First\nTwo  here\nLast'],
    ['Control+u', 'First\n here\nLast'],
    ['Control+k', 'First\nTwo words\nLast'],
    ['Alt+ArrowUp', 'Two words here\nFirst\nLast'],
    ['Alt+ArrowDown', 'First\nLast\nTwo words here'],
  ]) {
    await place();
    await field.press(key);
    assert.equal(await field.inputValue(), expected, key);
    await field.press('Meta+z');
    assert.equal(await field.inputValue(), body, 'Undo ' + key);
    assert.deepEqual(await selection(), [caret, caret]);
    await field.press('Meta+Shift+z');
    assert.equal(await field.inputValue(), expected, 'Redo ' + key);
    await field.press('Meta+z');
    assert.equal(await field.inputValue(), body, 'Undo after Redo ' + key);
  }

  // Two consecutive shortcuts must stay separate from one another.
  await field.press('Control+w');
  await field.press('Alt+ArrowUp');
  assert.equal(await field.inputValue(), 'Two  here\nFirst\nLast');
  await field.press('Meta+z');
  assert.equal(await field.inputValue(), 'First\nTwo  here\nLast');
  await field.press('Meta+z');
  assert.equal(await field.inputValue(), body);
  const list = page.getByRole('listbox', { name: 'People to mention' });
  await field.fill('Ask ');
  await page.keyboard.type('@am');
  await list.getByRole('option').first().waitFor();
  await field.press('Control+w');
  assert.equal(await field.inputValue(), 'Ask ');
  await list.waitFor({ state: 'hidden' });
  await field.press('Meta+z');
  assert.equal(await field.inputValue(), 'Ask @am');
  assert.deepEqual(await selection(), [7, 7]);
  await field.press('b');
  assert.equal(await field.inputValue(), 'Ask @amb');
  await list.getByRole('option').first().waitFor();
  await field.press('Enter');
  assert.equal(await field.inputValue(), 'Ask @amber ');

  // Ask is a form without a draft. In journalled editors check that
  // the actual moved text goes through the existing autosave path.
  if (surface === 'ask') return;
  const kind = surface === 'edit' ? 'message.edit_draft' : 'draft.save';
  const saved = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/command')) return false;
    const command = response.request().postDataJSON();
    return command.kind === kind && command.args.body === 'Second\nFirst';
  });
  await field.fill('First\nSecond');
  await field.press('Alt+ArrowUp');
  assert.equal(await field.inputValue(), 'Second\nFirst');
  assert.equal((await (await saved).json()).status, 'committed');
  if (surface === 'edit') {
    await field.press('Escape');
    await page.locator('dialog.room[open]').getByRole('button', { name: 'Edit', exact: true }).click();
  } else if (surface === 'new') {
    await field.press('Escape');
    await page.locator('#clew:not([data-new-thread]) #reply[data-journal=ready]').waitFor();
    await openNewThread(page);
  } else {
    // As in check-reply-drafts, let the commit's refresh finish before
    // tearing down the WebKit document. An earlier networkidle is stale.
    if (page.context().browser().browserType().name() === 'webkit') {
      const reads = () => watch.trace().requests.filter(r => r.endpoint === '/api/view');
      const deadline = performance.now() + 6000;
      let count, requests = reads();
      do {
        assert(performance.now() < deadline, 'draft reads did not settle');
        count = requests.length;
        await page.waitForTimeout(200);
        requests = reads();
      } while (requests.length !== count || requests.some(r => r.end == null));
    }
    await watch.reload();
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    if (surface === 'reader') await openReader(page, own);
  }
  await field.waitFor();
  assert.equal(await field.inputValue(), 'Second\nFirst', 'Recovered ' + surface);
}

async function exercise(browser, width, surface, board, mac) {
  const { origin, instance, own } = board;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390;
  const engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 520 : 900 }, hasTouch: phone, isMobile: phone });
  context.setDefaultTimeout(6000);
  if (keys) await context.addInitScript(mac => {
    Object.defineProperty(navigator, 'userAgentData', { value: undefined });
    Object.defineProperty(navigator, 'platform', { value: mac ? 'MacIntel' : 'Win32' });
  }, mac);
  const watches = new Map(), posts = [], prepared = [];
  context.on('page', page => watches.set(page, watchPage(page)));
  const errors = () => [...watches.values()].flatMap(watch => watch.failures());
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
      await page.locator('#thread-more:visible, #held-more:visible').first().press('Enter');
      await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
      [page] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
      await page.setViewportSize({ width, height: phone ? 520 : 900 });
      await reply().waitFor();
    }
    let field = reply();
    if (surface === 'new') {
      await openNewThread(page);
      field = page.locator('#reply textarea[aria-label="Write a new thread"]');
    } else if (surface === 'reader' || surface === 'edit') {
      const room = await openReader(page, own);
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
    if (keys) {
      await checkWritingKeys(page, field, surface, mac, own, watches.get(page));
      assert.deepEqual(errors(), []);
      assert.deepEqual(posts, [], 'writing keys submitted the draft');
      console.log(JSON.stringify({ pass: true, engine, width, surface, mac }));
      return;
    }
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
      assert.deepEqual(errors(), []);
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
      assert.deepEqual(errors(), []);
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
      assert.deepEqual(errors(), []);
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
    assert.deepEqual(errors(), []);
    console.log(JSON.stringify({ pass: true, engine, width, surface }));
  } catch (error) {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface, 'failure'].join('-') + '.png') }).catch(() => {});
    console.error({ engine, width, surface, mac, errors: errors(), posts }, error.stack);
    throw error;
  } finally { await context.close(); }
}

try {
  let first = true, failed = 0;
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of keys ? [1440, 390] : [1440, 390, 1280]) {
        const surfaces = keys ? ['reply', 'new', 'reader', 'edit', 'ask', 'window'] :
          CLEW_CONTROL || width === 1280 ? ['reply'] : ['reply','new','reader','edit','ask','window','slow','file'];
        if (!keys && !CLEW_CONTROL && width !== 390) surfaces.push('widen');
        for (const surface of surfaces) for (const mac of keys ? [true, false] : [true]) {
          if (!first) host.stdin.write('fresh\n');
          first = false;
          const { value } = await lines.next();
          if (!value) throw Error('Disposable board failed to start');
          try { await exercise(browser, width, surface, JSON.parse(value), mac); }
          catch { failed++; }
        }
      }
    } finally { await browser.close(); }
  }
  assert.equal(failed, 0, keys ? 'writing key cases failed' : 'mention cases failed');
} finally {
  host.stdin.end();
  await stopped;
}
