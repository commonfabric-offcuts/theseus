// Native menu and keyboard checks against a disposable board. The optional checkout
// lets the same driver demonstrate the missing behavior on its parent.
import { beforePreload } from './check-cold.mjs';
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
  await beforePreload(page);
  const timeout = 6000;
  page.setDefaultTimeout(timeout);
  // Poll from the driver so the page's CSP need not allow dynamic code.
  async function waitFor(predicate, arg) {
    const end = Date.now() + timeout;
    while (!await page.evaluate(predicate, arg)) {
      assert(Date.now() < end, 'Timed out waiting for ' + predicate);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
  }
  const errors = [], reads = [], catalogs = [], writes = [];
  const roomAssets = [];
  page.on('request', request => {
    if (/reading-room\.(css|mjs)/.test(request.url())) roomAssets.push(request.url());
    if (request.url().endsWith('/emoji-picker-data.mjs')) catalogs.push(request.url());
    if (request.url() === origin + '/api/command') writes.push(request.postDataJSON());
  });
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
    // Pinned pieces reads one summary after the first paint. The menu
    // must not issue another pin read before the first interaction.
    await page.addInitScript(() => {
      const fetch = window.fetch;
      window.pinStarts = [];
      window.fetch = function (url, init) {
        if (typeof init?.body === 'string' && init.body.includes('"topic_pins"')) {
          window.pinStarts.push(!!document.querySelector('#messages .message-card'));
        }
        return fetch.apply(this, arguments);
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator('#outline [aria-current=page]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('.fold-menu, [role=menu], .wiki-filing, .message-bar, .message-actions').count(), 0, 'No menu DOM before pressing');
    const countsPins = await page.locator('#open-pins').count() === 1;
    if (countsPins) await waitFor(() => window.pinStarts.length > 0);
    assert.deepEqual(await page.evaluate(() => window.pinStarts), countsPins ? [true] : []);
    assert.deepEqual(reads.filter(row => row.name === 'topic_pins').map(row => row.args.topic_id),
      countsPins ? ['orchard'] : []);
    assert.deepEqual([...catalogs, ...roomAssets], []);
    const card = cards.nth(1), next = cards.nth(2);
    const id = await card.getAttribute('data-id'), other = await next.getAttribute('data-id');
    const words = card.locator('.message-words');
    if (phone) await words.tap();
    else await words.hover();
    const button = card.locator('.message-actions');
    await button.waitFor();
    const shared = await card.locator('.message-bar').elementHandle();
    const barRect = await shared.boundingBox();
    const bubble = await words.boundingBox();
    assert.deepEqual(await shared.evaluate(el => Array.from(el.children, child => child.dataset.action)),
      ['reply', 'thumb', 'react', 'pin', 'more']);
    if (phone) {
      assert(await card.evaluate(el => el.classList.contains('lit')));
      assert.equal(barRect.width, width);
      assert.equal(barRect.y + barRect.height, 844);
      assert(await shared.evaluate(el => Array.from(el.children).every(child => child.clientWidth >= 44 && child.clientHeight >= 44)));
    } else {
      assert(bubble.width < 340);
      assert.equal(barRect.x, bubble.x + bubble.width + 6);
      assert.equal(barRect.y, bubble.y);
    }
    await photo('bar');
    if (phone) await button.tap();
    else await button.click();
    const message = await opened('message');
    if (!phone) {
      const rect = await menu.boundingBox(), trigger = await button.boundingBox();
      assert(Math.abs(rect.x + rect.width - trigger.x - trigger.width) <= 1);
      assert(Math.abs(rect.y - trigger.y - trigger.height) <= 1);
    }
    await press('End');
    assert(await menu.locator('button').last().evaluate(el => el === document.activeElement));
    await press('Escape');
    assert(await button.evaluate(el => el === document.activeElement));
    await focus(card);
    await press('Tab');
    assert(await card.locator('[data-action=reply]').evaluate(el => el === document.activeElement));
    await card.locator('[data-action=thumb]').dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0 });
    await focus(next);
    assert(await next.evaluate((node, bar) => node.contains(bar), shared));
    await next.locator('[data-action=thumb]').dispatchEvent('click', { detail: 1 });
    assert.equal(await page.locator('.message-bar').count(), 1);
    assert.equal(await next.locator('[data-action=thumb]').getAttribute('aria-pressed'), 'false');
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
    let release;
    const readerGate = new Promise(resolve => { release = resolve; });
    await page.route('**/reading-room.mjs', async route => { await readerGate; await route.continue(); });
    const requested = page.waitForRequest('**/reading-room.mjs');
    await choose('reader');
    await requested;
    await press('Escape');
    await focus(next);
    await press('Space');
    await page.locator('.fold-reader[open]').waitFor();
    release();
    const won = page.locator('dialog.room[open]');
    await won.waitFor();
    assert.equal(await won.getAttribute('data-message'), other);
    assert.equal(await won.locator('.message-words').textContent(), await next.locator('.message-words').textContent());
    assert.equal(roomAssets.length, 2);
    assert.equal(catalogs.length, 0);
    const more = won.locator('.room-more');
    await more.click();
    await won.getByRole('menu').waitFor();
    assert.equal(await menu.locator('.menu-caption span').textContent(), (await next.locator('.message-words').textContent()).slice(0, 120));
    assert.equal(page.context().pages().length, 1);
    for (const key of ['reader', 'fold', 'window', 'tab']) {
      assert.equal(await menu.locator('[data-command="' + key + '"]').count(), Number(key === 'tab' || key === 'window' && !phone));
    }
    await opened('reader-more');
    await press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert(await more.evaluate(el => el === document.activeElement));
    await more.click();
    await choose('reply');
    assert(await won.locator('textarea').evaluate(el => el === document.activeElement));
    await more.focus();
    await press('Escape');
    await won.waitFor({ state: 'detached' });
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
    const thread = page.locator(phone ? '#day-list a:not([aria-current])' : '#threads a').first();
    const topic = page.locator('#outline a[data-topic-id=trail]');
    async function showPanel(name) {
      if (!phone) return;
      await page.evaluate(() => scrollTo(0, 0));
      await page.locator('#held').waitFor({ state: 'hidden' });
      await page.locator('#phone-nav [aria-controls=' + (name === 'thread' ? 'all-threads' : 'topic-panel') + ']').tap();
      await (name === 'thread' ? thread : topic).waitFor();
    }
    async function hidePanel(name) {
      if (!phone) return;
      await page.locator(name === 'thread' ? '#back-to-thread' : '#topic-panel .panel-back').tap();
      await (name === 'thread' ? thread : topic).waitFor({ state: 'hidden' });
    }
    if (phone) {
      await focus(card);
      for (const control of [button, page.locator('#thread-title')]) {
        const rect = await control.boundingBox();
        assert(rect.width >= 44 && rect.height >= 44, JSON.stringify(rect));
      }
    }
    const stats = { message };
    await page.evaluate(() => document.activeElement.blur());
    for (const [name, row] of [['thread', thread], ['topic', topic]]) {
      await showPanel(name);
      await row.scrollIntoViewIfNeeded();
      const rect = await row.boundingBox();
      if (phone) assert(rect.width >= 44 && rect.height >= 44, JSON.stringify(rect));
      const dots = () => row.locator('.rail-actions').evaluate(el =>
        getComputedStyle(el, '::after').content !== 'none' && getComputedStyle(el).opacity !== '0');
      await page.mouse.move(1, 1);
      assert.equal(await dots(), phone);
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
      assert(await row.evaluate(el => el === document.activeElement), name + " menu did not restore focus");
      if (!phone) assert(await dots());
      await row.evaluate(el => el.blur());
      await hidePanel(name);
    }
    await showPanel('thread');
    const secondRoot = await thread.getAttribute('data-thread-id');
    assert.notEqual(secondRoot, root);
    await focus(thread);
    await press('Shift+F10');
    const moreThread = menu.getByRole('menuitem', { name: 'More', exact: true });
    if (phone) await moreThread.tap();
    else await moreThread.click();
    await choose('wiki');
    await page.getByRole('dialog', { name: 'File to wiki' }).waitFor();
    await press('Escape');
    assert.deepEqual(reads.filter(row => row.name === 'wiki_dossier_wikis').map(row => row.args.message_id),
      [root, root, secondRoot]);
    await hidePanel('thread');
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
    assert(!writes.some(write => write.kind === 'message.thumb'));
    assert.equal(catalogs.length, 0);
    // Keep a real write pending, move the one bar and check that only the
    // initial card shows the pending and confirmed thumb.
    const selected = cards.and(page.locator('[data-id="' + id + '"]'));
    const adjacent = cards.and(page.locator('[data-id="' + other + '"]'));
    const tap = node => phone ? node.tap() : node.click();
    const action = name => selected.locator('[data-action="' + name + '"]');
    const chip = code => selected.locator('.message-reactions [data-emoji="' + code + '"]');
    const sentThumb = Promise.withResolvers(), allowThumb = Promise.withResolvers();
    await page.route(origin + '/api/command', async route => {
      if (route.request().postDataJSON().kind === 'message.thumb') {
        sentThumb.resolve();
        await allowThumb.promise;
      }
      await route.continue();
    });
    const receipt = kind => page.waitForResponse(response => response.url() === origin + '/api/command' &&
      response.request().postDataJSON().kind === kind).then(async response => {
        const request = response.request().postDataJSON(), answer = await response.json();
        assert.equal(answer.operation_id, request.operation_id);
        assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
        assert.equal(request.target.message_id, id);
        return request;
      });
    const thumb = receipt('message.thumb');
    await focus(selected);
    await tap(action('thumb'));
    await sentThumb.promise;
    await chip('👍').waitFor();
    await focus(adjacent);
    assert.equal(await adjacent.locator('[data-action=thumb]').getAttribute('aria-pressed'), 'false');
    assert.equal(await adjacent.locator('.message-reactions').count(), 0);
    allowThumb.resolve();
    assert.equal((await thumb).args.thumbed, true);
    await page.unrouteAll({ behavior: 'wait' });
    await focus(selected);
    await selected.locator('[data-action=thumb][aria-pressed=true][aria-disabled=false]').waitFor();
    await tap(action('react'));
    await page.locator('.emoji-category:enabled').last().waitFor();
    assert.equal(catalogs.length, 1);
    const heart = receipt('message.react');
    await tap(page.locator('.emoji-choice[data-emoji="❤️"]').first());
    assert.equal((await heart).args.reacted, true);
    await selected.locator('.message-reactions [aria-disabled=false]').first().waitFor();
    assert.equal(await selected.locator('.message-reactions button').count(), 2);
    if (phone) {
      const note = await page.locator('.fold-note').boundingBox(), bar = await selected.locator('.message-bar').boundingBox();
      assert.equal(bar.y - note.y - note.height, 12);
    }
    await photo('reactions');
    for (const [emoji, kind] of [['❤️', 'message.react'], ['👍', 'message.thumb']]) {
      const result = receipt(kind);
      await tap(chip(emoji));
      const sent = await result;
      assert.equal(sent.args.reacted ?? sent.args.thumbed, false);
      await chip(emoji).waitFor({ state: 'detached' });
      // Removing the last chip lets the next card slide under the pointer.
      await focus(selected);
      await selected.locator('[data-action=thumb][aria-disabled=false]').waitFor();
    }
    for (const pinned of [true, false]) {
      const result = receipt('topic_pin.set');
      await tap(action('pin'));
      assert.deepEqual((await result).args, { kind: 'message', pinned });
      await selected.locator('[data-action=pin][aria-disabled=false][aria-pressed=' + pinned + ']').waitFor();
    }
    await tap(action('reply'));
    await page.locator('#reply[data-reply-target="' + id + '"] textarea:focus').waitFor();
    assert.equal(await page.locator('.message-bar').count(), 0);
    await press('Escape');
    // Check the actual Core receipt, not just the presence of a button.
    async function save(row, choice, kind, target) {
      await focus(row);
      assert(await row.evaluate(el => el === document.activeElement), 'Failed to focus ' + choice);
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
    // Check both controls on the same thread. The inline title cannot
    // take focus until scrolling back to the top hides the held bar.
    const title = page.locator('#thread-title'), heldMore = page.locator('#held-more');
    const pinThread = async row => {
      for (const pinned of [true, false]) {
        const sent = await save(row, 'pin', 'topic_pin.set', { topic_id: 'orchard', message_id: root });
        assert.equal(sent.args.pinned, pinned);
      }
    };
    await page.evaluate(() => scrollTo(0, 230));
    await heldMore.waitFor();
    assert(await title.isHidden());
    const position = await page.evaluate(() => scrollY);
    await pinThread(heldMore);
    assert.equal(await page.evaluate(() => scrollY), position);
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator('#held').waitFor({ state: 'hidden' });
    await title.waitFor();
    await pinThread(title);
    await showPanel('topic');
    // The joined outline retains links. Track each command's own
    // workspace projection through completion, including Archive and Undo.
    const projected = () => page.waitForResponse(r => {
      if (r.url() !== origin + '/api/view') return false;
      const request = r.request().postDataJSON();
      return request.name === 'changes' && request.args.windows.some(w => w.scope.kind === 'workspace');
    }).then(async r => {
      await r.finished();
      await waitFor(() => {
        const retry = document.getElementById('retry-topics');
        return !retry.disabled && retry.getAttribute('aria-disabled') !== 'true';
      });
    });
    const beforeRead = projected();
    await save(topic, 'read', 'topic.read_through', { topic_id: 'trail' });
    await beforeRead;
    await save(topic, 'down', 'outline.order_set', { workspace_id: 'w' });
    await waitFor(() => document.querySelector('#outline a')?.dataset.topicId !== 'trail');
    // This fixture reader cannot archive. Simulate only the manager projection
    // and its two receipts, leaving the real writes above untouched.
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
    const beforeArchive = projected();
    gate.resolve();
    await choose('archive');
    const notice = page.locator('.release-toast').filter({ has: page.getByText('Archived', { exact: true }) });
    await notice.waitFor();
    await hidePanel('topic');
    if (phone) {
      await selected.locator('.message-words').tap();
      const bar = await selected.locator('.message-bar').boundingBox(), rect = await notice.boundingBox();
      assert.equal(bar.y - rect.y - rect.height, 12);
    }
    await photo('archived');
    await beforeArchive;
    const undoProjection = projected();
    await tap(notice.getByRole('button', { name: 'Undo', exact: true }));
    await undoProjection;
    assert.deepEqual(archives.map(a => [a.target.topic_id, a.args.archived, a.expected.topic_fields.archived]),
      [['trail', true, false], ['trail', false, true]]);
    await page.unrouteAll({ behavior: 'wait' });
    await showPanel('topic');
    await save(topic, 'state', 'topic.update', { topic_id: 'trail' });
    await hidePanel('topic');
    await showPanel('thread');
    const active = await page.locator('#messages').getAttribute('data-thread-id');
    const filed = [];
    page.on('request', r => {
      if (r.url() === origin + '/api/command' && r.postDataJSON().kind === 'stack.aside') filed.push(r);
    });
    await focus(thread);
    await press('Shift+F10');
    await choose('close-thread');
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), active);
    assert.equal(filed.length, 0);
    if (phone) {
      await thread.tap();
      await page.waitForURL(/message=/);
    }
    assert.deepEqual(errors, []);
    return { width, stats, focus: true, reader: true, filedFrom: 3, replies: 5, draft: true, committed: 16, moved: true, catalogs: catalogs.length };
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
