// Native menu and keyboard checks against a disposable board. The optional checkout
// lets the same driver demonstrate the missing behavior on its parent.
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

async function check(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, hasTouch: phone,
    viewport: { width, height: phone ? 844 : 900 } });
  page.setDefaultTimeout(6000);
  const errors = [], reads = [];
  page.on('dialog', async dialog => { errors.push(dialog.message()); await dialog.dismiss(); });
  const photo = async name => {
    if (CLEW_PICTURES) await page.screenshot({
      path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png') });
  };
  page.on('pageerror', error => errors.push({ message: error.message, stack: error.stack }));
  page.on('request', r => { if (r.url() === origin + '/api/view') reads.push(r.postDataJSON()); });
  const cards = page.locator('#messages > .message-card');
  const menu = page.getByRole('menu');
  const writer = page.locator('#inline-writing-body');
  const press = key => page.keyboard.press(key);
  const choose = async key => {
    const button = menu.locator('[data-command="' + key + '"]');
    if (phone) await button.tap();
    else await button.click();
    assert.equal(await menu.count(), 0);
  };
  const focus = async card => card.evaluate(el => { el.tabIndex = -1; el.focus(); });
  async function opened(name) {
    await menu.waitFor();
    if (name === 'topic') await menu.locator('[data-command=read]:not([aria-disabled=true])').waitFor();
    if (name === 'thread') await menu.locator('[data-command=pin]:not([aria-disabled=true])').waitFor();
    assert.equal(await menu.count(), 1);
    const stats = await menu.evaluate(el => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      const rows = Array.from(el.querySelectorAll('button'));
      return { width: rect.width, height: rect.height, font: style.fontSize, ink: style.color,
        bg: style.backgroundColor, radius: style.borderTopLeftRadius,
        shortest: Math.min(...rows.map(row => row.getBoundingClientRect().height)),
        narrowest: Math.min(...rows.map(row => row.getBoundingClientRect().width)),
        fits: rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth };
    });
    assert(stats.fits && stats.shortest >= (phone ? 44 : 32) && (!phone || stats.narrowest >= 44), JSON.stringify(stats));
    assert.equal(stats.font, phone ? '16px' : '14.5px');
    assert.equal(stats.bg, 'rgb(11, 14, 15)');
    assert.equal(stats.ink, 'rgb(243, 244, 241)');
    assert.equal(stats.radius, phone ? '10px' : '5px');
    await photo(name);
    return stats;
  }
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator('#outline [aria-current=page]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('.fold-menu, [role=menu], .wiki-filing').count(), 0, 'No menu DOM before pressing');
    const card = cards.nth(1), next = cards.nth(2);
    const id = await card.getAttribute('data-id'), other = await next.getAttribute('data-id');
    const words = card.locator('.message-words');
    if (phone) await words.tap();
    else await words.hover();
    const button = card.locator('.message-actions');
    if (phone) await button.tap();
    else await button.click();
    const message = await opened('message');
    await press('End');
    assert(await menu.locator('button').last().evaluate(el => el === document.activeElement));
    await press('Escape');
    assert(await button.evaluate(el => el === document.activeElement));
    await focus(card);
    await card.evaluate(el => {
      const selection = getSelection();
      selection.selectAllChildren(el.querySelector('.message-words'));
      if (selection.isCollapsed) throw Error('Selection missing');
      for (const [key, modifiers] of [['r', {}], [' ', {}], ['k', { altKey: true, code: 'KeyK' }]]) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
        if (!el.dispatchEvent(event)) throw Error('Key consumed with selected text');
      }
      selection.removeAllRanges();
      for (const modifiers of [{ isComposing: true }, { repeat: true }, { ctrlKey: true }, { metaKey: true }]) {
        const event = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true, ...modifiers });
        if (!el.dispatchEvent(event)) throw Error('Modified or composing key consumed');
      }
    });
    await words.click({ button: 'right' });
    await choose('reader');
    const dialog = page.getByRole('dialog', { name: 'Reader' });
    await dialog.waitFor();
    assert.equal(await dialog.locator('.message-words').textContent(), await words.textContent());
    await press('Escape');
    await focus(next);
    await press('Space');
    await dialog.waitFor();
    assert.equal(await dialog.locator('.message-words').textContent(), await next.locator('.message-words').textContent());
    await press('Escape');
    await focus(card);
    await press('Shift+F10');
    await choose('wiki');
    await page.getByRole('dialog', { name: 'File to wiki' }).waitFor();
    await press('Escape');
    await focus(next);
    await press('Alt+k');
    await page.getByRole('dialog', { name: 'File to wiki' }).waitFor();
    await press('Escape');
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    assert.deepEqual(reads.filter(row => row.name === 'wiki_dossier_wikis').map(row => row.args.message_id), [root, root]);
    const thread = page.locator('#threads a').first(), topic = page.locator('#outline a[data-topic-id=trail]');
    if (phone) {
      for (const control of [button, thread, topic, page.locator('#thread-title')]) {
        const rect = await control.boundingBox();
        assert(rect.width >= 44 && rect.height >= 44, JSON.stringify(rect));
      }
    }
    const stats = { message };
    await page.evaluate(() => document.activeElement.blur());
    for (const [name, row] of [['thread', thread], ['topic', topic]]) {
      await row.scrollIntoViewIfNeeded();
      const rect = await row.boundingBox();
      const dots = () => row.evaluate(el => {
        const pseudo = getComputedStyle(el, '::after');
        return pseudo.content !== 'none' && pseudo.opacity !== '0';
      });
      await page.mouse.move(1, 1);
      assert.equal(await dots(), false);
      if (width === 1440) await photo(name + '-rest');
      if (phone) {
        await page.mouse.move(rect.x + 12, rect.y + rect.height / 2);
        await page.mouse.down();
        await menu.waitFor();
        await page.mouse.up();
        assert(page.url().includes('topic=orchard'));
      } else {
        await row.hover();
        assert.equal(await dots(), true);
        assert.deepEqual(await row.boundingBox(), rect);
        if (width === 1440) await photo(name + '-hover');
        await row.click({ position: { x: rect.width - 10, y: rect.height / 2 } });
      }
      stats[name] = await opened(name);
      if (name === 'topic') {
        assert(await menu.locator('button').first().evaluate(el => el === document.activeElement));
        assert.equal(await menu.locator('[data-command=state]').textContent(), 'Mark done');
        assert.equal(await menu.locator('[data-command=copy]').textContent(), 'Copy link');
      }
      await press('Escape');
      assert.equal(await menu.count(), 0);
      assert(await row.evaluate(el => el === document.activeElement));
      if (!phone) assert(await dots());
      await row.evaluate(el => el.blur());
    }
    const secondRoot = await thread.getAttribute('data-thread-id');
    assert.notEqual(secondRoot, root);
    await focus(thread);
    await press('Shift+F10');
    await choose('wiki');
    await page.getByRole('dialog', { name: 'File to wiki' }).waitFor();
    await press('Escape');
    assert.deepEqual(reads.filter(row => row.name === 'wiki_dossier_wikis').map(row => row.args.message_id),
      [root, root, secondRoot]);
    for (const [target, key] of [[id, 'Enter'], [other, 'r'], [id, 'menu'], [other, 'Meta+Enter']]) {
      const row = cards.and(page.locator('[data-id="' + target + '"]'));
      await focus(row);
      const fromMenu = key === 'menu' || key === 'Meta+Enter';
      if (fromMenu) await press('Shift+F10');
      if (key === 'menu') await choose('reply');
      else await press(key);
      await page.locator('#reply[data-reply-target="' + target + '"] textarea:focus').waitFor();
      assert.equal(await writer.inputValue(), fromMenu ? 'r \n' : '');
      if (!fromMenu) {
        await press('r');
        await press('Space');
        await press('Enter');
        assert.equal(await writer.inputValue(), 'r \n');
        await press('Alt+k');
        assert.equal(await page.locator('dialog[open], [role=menu]').count(), 0);
        await writer.fill('r \n');
      }
      await press('Escape');
    }
    // Check the actual Core receipt, not just the presence of a button.
    async function save(row, choice, kind, target) {
      await focus(row);
      await press('Shift+F10');
      const [result] = await Promise.all([
        page.waitForResponse(r => r.url() === origin + '/api/command' && r.request().postDataJSON().kind === kind),
        choose(choice),
      ]);
      const sent = result.request().postDataJSON(), receipt = await result.json();
      assert.equal(receipt.status, 'committed', JSON.stringify({ kind, error: receipt.error }));
      assert.equal(receipt.operation_id, sent.operation_id);
      assert.deepEqual(sent.target, target);
      return sent;
    }
    const selected = cards.and(page.locator('[data-id="' + id + '"]'));
    await save(selected, 'unread', 'message.mark', { message_id: id });
    // Wait for the committed star to reach this visit. Reloading would
    // hide stale live updates and interrupt WebKit's outstanding view.
    const received = page.waitForResponse(async response => {
      if (response.url() !== origin + '/api/view' || response.request().postDataJSON().name !== 'topic_opening') return false;
      const { feed } = await response.json();
      return feed?.items.some(row => row.id === id && row.acts?.starred);
    });
    const star = await save(selected, 'star', 'message.star', { message_id: id });
    assert.equal(star.args.starred, true);
    await received;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const unstar = await save(selected, 'star', 'message.star', { message_id: id });
    assert.equal(unstar.args.starred, false);
    assert.equal(unstar.expected.star_revision, star.expected.star_revision + 1);
    const pin = await save(page.locator('#thread-title'), 'pin', 'topic_pin.set', { topic_id: 'orchard', message_id: root });
    assert.equal(pin.args.pinned, true);
    const unpin = await save(page.locator('#thread-title'), 'pin', 'topic_pin.set', { topic_id: 'orchard', message_id: root });
    assert.equal(unpin.args.pinned, false);
    const beforeRead = await topic.elementHandle();
    await save(topic, 'read', 'topic.read_through', { topic_id: 'trail' });
    await beforeRead.waitForElementState('hidden');
    await save(topic, 'down', 'outline.order_set', { workspace_id: 'w' });
    await page.waitForFunction(() => document.querySelector('#outline a')?.dataset.topicId !== 'trail');
    // This fixture reader cannot archive. Simulate only the manager projection
    // and its two receipts, leaving the nine real writes above untouched.
    const archives = [], ready = Promise.withResolvers(), gate = Promise.withResolvers();
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic' || args.topic_id !== 'trail') return route.continue();
      const response = await route.fetch(), data = await response.json();
      ready.resolve();
      await gate.promise;
      await route.fulfill({ response, json: { ...data, topic: { ...data.topic, reader_manages: true } } });
    });
    await page.route(origin + '/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'topic.update') return route.continue();
      archives.push(request);
      const { instance_id, operation_id, kind } = request;
      await route.fulfill({ json: { instance_id, operation_id, kind, recorded: true, status: 'committed', result: {}, affected: [] } });
    });
    await focus(topic);
    await press('Shift+F10');
    await ready.promise;
    const first = menu.locator('button').first();
    assert(await first.evaluate(el => el === document.activeElement && el.ariaDisabled === 'true'));
    await press('Enter');
    assert.equal(archives.length, 0);
    assert.equal(await menu.count(), 1);
    gate.resolve();
    await choose('archive');
    const notice = page.locator('.release-toast');
    await notice.getByText('Archived').waitFor();
    await photo('archived');
    const oldTopic = await topic.elementHandle();
    await notice.getByText('Undo').click();
    await oldTopic.waitForElementState('hidden');
    assert.deepEqual(archives.map(a => [a.target.topic_id, a.args.archived, a.expected.topic_fields.archived]),
      [['trail', true, false], ['trail', false, true]]);
    await page.unrouteAll({ behavior: 'wait' });
    await save(topic, 'state', 'topic.update', { topic_id: 'trail' });
    await save(thread, 'keep-dossier', 'stack.aside', { message_id: await thread.getAttribute('data-thread-id') });
    if (phone) {
      await thread.tap();
      await page.waitForURL(/message=/);
    }
    assert.deepEqual(errors, []);
    return { width, stats, focus: true, reader: true, filedFrom: 3, replies: 4, draft: true, committed: 9 };
  } finally { await page.close(); }
}
const directory = await mkdtemp(join(scratch, 'menus-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--paired', '--checkout', checkout, '--scratch', directory],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let fresh = false;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1280, 390]) {
        if (fresh) host.stdin.write('fresh\n');
        fresh = true;
        const { origin, instance, builds } = JSON.parse((await lines.next()).value);
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.match(instance, /^synthetic-/);
        const result = await check(browser, origin, width);
        console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), builds, ...result }));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
