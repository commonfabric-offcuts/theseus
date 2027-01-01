// Exercise writes on the disposable board. Project the approved result
// and timestamp fields so the same check also runs before Core adds dates.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { watchPage } from './check-page-errors.mjs';

export async function checkCompletion(browser, origin, width, post) {
  const { topic, root, result, other } = await post('finish' + width);
  const phone = width === 390, prior = width === 1440 ? 0 : 2;
  const today = phone ? '#overview-done' : '#threads .done-today';
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(5500);
  const visits = watchPage(page), find = selector => page.locator(selector);
  const press = node => phone ? node.tap() : node.click();
  const key = shortcut => page.keyboard.press(shortcut);
  const end = find('#mark-done'), summary = find('#finished-thread');
  const ready = id => find('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
  const open = () => visits.goto(origin + '/clew/?' + new URLSearchParams({ topic, message: root }));
  const pictures = process.env.CLEW_PICTURES;
  const picture = async name => {
    if (pictures) await page.screenshot({ path: join(pictures,
      [browser.browserType().name(), width, 'completion', name].join('-') + '.png') });
  };
  const words = 'New pane fitted and checked.';
  const writes = [];
  let delayedOpening, delayedUndo, failReturn = false;
  const reopened = find('#topic-active a[data-thread-id="' + root + '"]');
  let kind = 'preview', dated = true, refusal = false, receipt, gate, shelves = 0;
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'dossier_archive') {
      shelves++;
      if (args.fold !== 'done' || !dated) return route.continue();
      const response = await route.fetch(), json = await response.json();
      for (const item of json.items) if (item.aside_done) item.aside_done_ms = Date.now();
      return route.fulfill({ response, json });
    }
    if (name !== 'topic_opening' || args.topic_id !== topic) return route.continue();
    if (failReturn && !new URL(page.url()).searchParams.has('message'))
      return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', retryable: true } } });
    if (delayedOpening) await delayedOpening.promise;
    const response = await route.fetch(), json = await response.json();
    const cover = { stands: 'The greenhouse is ready.', owner: 'reader', waiting: [],
      birth: { nature: 'Fix', done_when: 'Replace the broken pane.' },
      payload: { text: words, message_id: result, kind } };
    for (const item of json.feed.items) {
      if (item.stack_position?.root_id !== root) continue;
      const facts = { name: { text: 'Greenhouse repairs' }, cover, cover_revision: 4 };
      Object.assign(item.stack_position, facts);
      if (item.id === root) Object.assign(item.acts, facts);
    }
    await route.fulfill({ response, json });
  });
  await page.route(origin + '/api/command', async route => {
    const request = route.request().postDataJSON();
    if (!['stack.trash', 'stack.aside'].includes(request.kind)) return route.continue();
    writes.push(request);
    if (delayedUndo && request.args.undo_done) {
      const response = await route.fetch();
      await delayedUndo.promise;
      return route.fulfill({ response });
    }
    if (!request.args.done) return route.continue();
    if (refusal) return route.fulfill({ json: { ...request, status: 'rejected', recorded: true, result: null,
      error: { code: 'REVISION_CONFLICT', message: 'The thread changed.' } } });
    if (gate) await gate.promise;
    const response = await route.fetch(), json = await response.json();
    assert.equal(json.status, 'committed');
    if (dated) json.result.done_ms = Date.now();
    receipt = Date.now();
    await route.fulfill({ response, json });
  });
  try {
    kind = 'release';
    await open();
    await ready(root);
    assert(!await end.evaluate(el => el.classList.contains('ready')));
    refusal = true;
    await press(end);
    await find('.fold-note').filter({ hasText: 'The thread changed.' }).waitFor();
    assert.equal(await find('.finish-line').count(), 0);
    assert(!await summary.isVisible());
    // The conflict refreshes the opening. Let that read finish before
    // replacing the document so the browser does not cancel it mid-flight.
    await page.waitForLoadState('networkidle');
    refusal = false;
    kind = 'preview';
    await open();
    await ready(root);
    await page.evaluate(() => document.fonts.ready);
    if (!phone) {
      await press(find('#you'));
      const back = find('#settings > button').first();
      await back.press('Meta+Backspace');
      await find('#settings [aria-pressed]').first().press('Meta+Shift+ArrowRight');
      await press(back);
      await find('#settings').waitFor({ state: 'hidden' });
      await ready(root);
      assert.equal(writes.length, 1);
    }
    await press(find('#open-pins'));
    const pinned = find('#pins-gallery #open-pins');
    await pinned.press('Meta+Backspace');
    await pinned.press('Meta+Shift+ArrowRight');
    await press(find('#pins-gallery .topic-tabs .open-feed'));
    await find('#pins-gallery').waitFor({ state: 'hidden' });
    await ready(root);
    assert.equal(writes.length, 1);
    const link = find('#cover-result');
    assert.equal(await link.textContent(), words);
    assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('message'), result);
    await press(link);
    await page.waitForFunction(id => new URL(location.href).searchParams.get('message') === id, result);
    await ready(root);
    await find('#mark-done.ready').waitFor();
    assert.equal((await end.boundingBox()).height, 52);
    assert.equal(await find('#finish-thread > span').textContent(), words);
    assert.equal(await find('#messages + #finish-thread').count(), 1);
    const showList = async () => {
      if (phone) await press(find('#phone-nav [aria-controls=all-threads]'));
    };
    const hideList = async () => {
      if (!phone) return;
      await press(find('#back-to-thread'));
      await find('#all-threads').waitFor({ state: 'hidden' });
    };
    if (prior) {
      await showList();
      const shelf = find((phone ? '#past-list' : '#threads') + ' [data-group=Done]');
      await press(shelf);
      await find(today + ' i[data-operation]').nth(prior - 1).waitFor();
      await press(shelf);
      await hideList();
    }
    const tones = await find('#messages .message-face:visible').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).backgroundColor));
    const box = find('#inline-writing-body');
    await box.fill('The next inspection is Friday.');
    await box.press('Meta+Backspace');
    await box.press('Meta+z');
    assert.equal(writes.length, 1);
    await box.fill('Keep my notes.');
    await box.blur();
    await end.scrollIntoViewIfNeeded();
    await picture('before');
    const before = (await end.boundingBox()).y;
    const openedShelves = shelves;
    gate = Promise.withResolvers();
    const sent = page.waitForRequest(r => r.url() === origin + '/api/command' && r.postDataJSON().args?.done);
    await press(end);
    await sent;
    assert.equal(writes.length, 2);
    assert(!await summary.isVisible() && !await find('.finish-line').count());
    gate.resolve();
    await find('.finish-line').waitFor();
    await summary.waitFor();
    const elapsed = Date.now() - receipt;
    assert(elapsed < 1400, 'Completion took ' + elapsed);
    await page.waitForTimeout(Math.max(0, 800 - elapsed));
    await picture('drawing');
    assert.equal(await find('#threads .done-today .ring').count(), phone ? 0 : 1);
    assert.deepEqual(await summary.locator('dt').allTextContents(), ['Began with', 'Finished', 'Took', 'Thanks to']);
    assert.equal(await summary.locator('dd').nth(1).textContent(), words);
    assert(!await find('.release-toast').isVisible());
    const faces = await summary.locator('.helper b').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).backgroundColor));
    assert.deepEqual(faces, tones);
    const next = summary.locator('button').first();
    await page.waitForFunction(node => document.activeElement === node, await next.elementHandle());
    assert.equal(await find('#threads .done-today > div > i:visible').count(), phone ? 0 : prior + 1);
    assert.equal(shelves, openedShelves);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.waitForFunction(node => !node.getAnimations({ subtree: true }).length, await summary.elementHandle());
    await picture('end');
    if (prior) {
      await showList();
      await find(today + ' i[data-operation]').nth(2).waitFor();
      assert.equal(await find(today + ' i[data-operation]').count(), 3);
      const title = find(phone ? '#thread-total' : '#thread-heading');
      assert.equal((await find(today).boundingBox()).x, (await title.boundingBox()).x);
      if (pictures && phone) await page.waitForTimeout(220); // Let the tap highlight fade.
      await picture('three');
      await hideList();
    }
    if (width === 1280) await page.waitForTimeout(8200);
    if (width === 1440) delayedUndo = Promise.withResolvers();
    await key('Meta+z');
    if (delayedUndo) {
      // The opening sees our own inverse before its confirmation reaches Clew.
      await reopened.waitFor({ timeout: 15000 });
      delayedUndo.resolve();
      delayedUndo = null;
    }
    await ready(root);
    assert.equal(await box.inputValue(), 'Keep my notes.');
    assert.equal(writes.at(-1).args.undo_done, writes[1].operation_id);
    assert.equal(await find('.done-today i').count(), 0);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await picture('undo');
    const after = (await end.boundingBox()).y;
    assert(Math.abs(before - after) < 1, JSON.stringify({ before, after }));
    for (const [shortcut, name] of [['Meta+Backspace', 'Moved to Trash'], ['Meta+Control+ArrowRight', 'Archived']]) {
      await find('#thread-title').press(shortcut);
      await find('.release-toast').getByText(name).waitFor();
      await key('Meta+z');
      await ready(root);
      assert.equal(await box.inputValue(), 'Keep my notes.');
    }
    const heading = find('#thread-title:visible, #held-more:visible').first();
    await heading.press('Shift+F10');
    await press(find('[role=menu] [data-command=trash]'));
    await find('.release-toast').getByText('Moved to Trash').waitFor();
    await key('Meta+z');
    await ready(root);
    assert.equal(await box.inputValue(), 'Keep my notes.');
    dated = false;
    await press(end);
    await find('.finish-line').waitFor();
    await key('Escape');
    await summary.waitFor();
    assert.equal(await find('#threads .done-today i').count(), 0);
    assert(await find('#threads .done-today').isHidden());
    assert.equal(await summary.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    await press(summary.locator('button').last());
    await ready(root);
    await press(end);
    await find('.finish-line').waitFor();
    // Hold the editor journal's completion callback across the two real
    // keydown events. The saved data and the transaction are unchanged.
    await page.evaluate(() => {
      const start = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = start.apply(this, args);
        if (args[0] === 'editors' && args[1] === 'readwrite') {
          IDBDatabase.prototype.transaction = start;
          tx.addEventListener('complete', event => {
            event.stopImmediatePropagation();
            window.releaseDraft = () => tx.oncomplete(event);
          }, { once: true });
        }
        return tx;
      };
    });
    await box.fill('Updated during the finish.');
    await box.blur();
    const mark = writes.at(-1);
    const undone = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().args?.undo_done === mark.operation_id);
    await page.keyboard.down('Meta');
    await page.waitForFunction(() => !!window.releaseDraft && !document.querySelector('.finish-line'));
    assert(!await summary.isVisible());
    await key('z');
    await page.keyboard.up('Meta');
    await page.evaluate(() => window.releaseDraft());
    await undone;
    await ready(root);
    assert.equal(writes.filter(r => r.args.undo_done === mark.operation_id).length, 1);
    assert.equal(await box.inputValue(), 'Updated during the finish.');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (phone) {
      for (const retry of [true, false]) {
        failReturn = true;
        await press(end);
        await find('#retry').waitFor({ timeout: 15000 });
        const fallback = find('.release-toast').getByText('Undo');
        await fallback.waitFor();
        assert(!await summary.isVisible());
        failReturn = false;
        if (retry) {
          await press(find('#retry'));
          await summary.waitFor();
          assert(!await fallback.isVisible());
          await press(summary.locator('button').last());
        } else await press(fallback);
        await ready(root);
        assert.equal(await box.inputValue(), 'Updated during the finish.');
      }
    }
    if (width === 1440) {
      dated = true;
      delayedOpening = Promise.withResolvers();
      await press(end);
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('message'));
      assert(!await find('.release-toast').isVisible());
      delayedOpening.resolve();
      await summary.waitFor();
      assert(await summary.locator('button').last().isVisible());
      assert(await next.isVisible());
      await post('other-post');
      await find('#topic-active a strong').filter({ hasText: /new/ }).waitFor({ timeout: 15000 });
      assert.equal(await find('#threads .done-today > div > i').count(), 1);
      assert(await summary.locator('button').last().isVisible());
      const second = await browser.newPage();
      try {
        await second.goto(origin + '/clew/?' + new URLSearchParams({ topic, message: root }));
        await second.locator('#thread-people').filter({ hasText: /^Done/ }).waitFor();
        await second.locator('#thread-title').press('Shift+F10');
        await second.locator('[role=menu] [data-command=reopen]').click();
        await second.locator('#mark-done').waitFor();
      } finally { await second.close(); }
      await page.bringToFront();
      await reopened.waitFor({ timeout: 15000 });
      assert(!await summary.isVisible());
      const count = writes.length;
      await key('Meta+z');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
      assert.equal(writes.length, count);
      assert.equal(await find('#threads .done-today i').count(), 0);
      await press(reopened);
      await ready(root);
    }
    await heading.press('Meta+Shift+ArrowRight');
    await summary.waitFor();
    assert.equal(await summary.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    assert.equal(await find('.finish-line').count(), 0);
    await next.press('Enter');
    await ready(other);
    assert.deepEqual(visits.failures(), []);
    return { width, phone, elapsed, before, after, writes: writes.length, shelves, openedShelves };
  } catch (error) {
    console.error({ width, errors: visits.failures(), writes: writes.map(w => w.args), body: (await find('body').innerText()).slice(-500) });
    await picture('failure');
    throw error;
  } finally {
    gate?.resolve();
    delayedOpening?.resolve();
    delayedUndo?.resolve();
    await page.close();
  }
}
