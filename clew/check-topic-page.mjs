// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

// Exercise touch even at desktop width without changing the mouse checks.
async function checkDelayedFocus(browser, origin, width, { garden, oldest, newest }) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: true, isMobile: phone });
  page.setDefaultTimeout(7000);
  const visits = watchPage(page);
  const find = selector => page.locator(selector);
  const focused = node => node.evaluate(el => el === document.activeElement);
  const rows = find('#topic-active a');
  const pending = request => {
    if (request.url() !== origin + '/api/view') return false;
    const { name, args } = request.postDataJSON();
    return name === 'topic_open_dossiers' && args.topic_id === garden &&
      request.headers()['x-aim-read-class'] === 'foreground';
  };
  // Closing starts a new visit. The main list waits for Keep rows,
  // but the rail and the phone's Threads view already have links.
  async function delayed(check) {
    await visits.goto(origin + '/clew/?' + new URLSearchParams({ topic: garden, message: oldest }));
    await find('#reply[data-journal=ready] textarea').waitFor();
    const gate = Promise.withResolvers();
    const delay = async route => {
      if (pending(route.request())) await gate.promise;
      await route.continue();
    };
    await page.route('**/api/view', delay);
    try {
      await Promise.all([page.waitForRequest(pending), find('#close-thread').tap()]);
      await find('#topic-active button:disabled').waitFor();
      await check(async () => {
        gate.resolve();
        await rows.nth(2).waitFor({ state: 'attached' });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      });
    } finally {
      gate.resolve();
      await page.unroute('**/api/view', delay);
    }
  }
  try {
    await page.addInitScript(inspectClipboard);
    await delayed(async finish => {
      await finish();
      assert(await focused(rows.last()));
      assert.equal(await rows.last().getAttribute('data-thread-id'), oldest);
    });
    for (const keyboard of [false, true]) await delayed(async finish => {
      if (phone) await find('#phone-nav [aria-controls=all-threads]').tap();
      const link = find((phone ? '#day-list' : '#threads') + ' a[data-thread-id="' + newest + '"]');
      if (keyboard) await link.press('Shift+F10');
      else await link.locator('.rail-actions').tap();
      const copy = find('[role=menu] [data-command=link]');
      await copy.waitFor();
      const selected = await find('[role=menuitem]:focus').elementHandle();
      await finish();
      assert(await copy.isVisible(), 'Completing the thread list dismissed the menu');
      assert(await selected.evaluate(node => node === document.activeElement));
      if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        [browser.browserType().name(), width, keyboard ? 'delayed-keyboard' : 'delayed-tap'].join('-') + '.png') });
      if (keyboard) {
        const count = await find('[role=menuitem]').count();
        for (let i = 0; i < count && !await focused(copy); i++) await page.keyboard.press('ArrowDown');
        assert(await focused(copy));
        await page.keyboard.press('Enter');
      } else await copy.tap();
      await page.waitForFunction(() => window.copied);
      assert.equal(await page.evaluate(() => window.copied), origin + '/clew/?' + new URLSearchParams({ topic: garden, message: newest }));
    });
    await delayed(async finish => {
      if (phone) await find('#phone-nav [aria-controls=topic-panel]').tap();
      await find('#new-topic').tap();
      const name = find('#topic-name');
      await find('#topic-name:focus').waitFor();
      await page.keyboard.type('Garden');
      await finish();
      assert(await focused(name));
      await page.keyboard.type(' plans');
      assert.equal(await name.inputValue(), 'Garden plans');
    });
    await delayed(async finish => {
      await find('#clew-search').tap();
      const field = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');
      await field.waitFor();
      assert(await focused(field));
      await finish();
      assert(await focused(field));
    });
    // A press still counts if it leaves no control focused.
    for (const press of [() => page.keyboard.press('Escape'), () => find('#topic-title').tap()]) {
      await delayed(async finish => {
        await press();
        await finish();
        assert.equal(await find('#topic-list :focus').count(), 0);
      });
    }
    assert.deepEqual(visits.failures(), []);
  } finally { await page.close(); }
}

// Inspect the destination of the real command without touching the host clipboard.
function inspectClipboard() {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async url => { window.copied = url; } },
  });
}

async function exercise(browser, origin, width, post) {
  const { active, prior, kept, latest, none, last, archive, done, never, former, only,
    many, oldest, second, through } = await post(String(width));
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(7000);
  const visits = watchPage(page);
  const find = selector => page.locator(selector);
  const go = (topic, id) => visits.goto(origin + '/clew/?topic=' + topic + (id ? '&message=' + id : ''));
  const ready = id => find('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
  const press = node => phone ? node.tap() : node.click();
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const rows = find('#topic-active a'), past = find('#topic-past a');
  const box = find('#inline-writing-body'), arrow = find('#close-thread'), create = find('#topic-new');
  const row = id => find('#topic-list a[data-thread-id="' + id + '"]');
  const toast = find('.release-toast'), undo = toast.getByText('Undo');
  const order = node => node.evaluateAll(rows => rows.map(row => row.dataset.threadId));
  const writes = [];
  page.on('request', req => {
    if (req.url() === origin + '/api/command' && req.postDataJSON().kind === 'stack.aside') writes.push(req.postDataJSON());
  });
  async function picture(name) {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      [browser.browserType().name(), width, name].join('-') + '.png') });
  }
  async function checkTopic() {
    await find('#topic-list:visible').waitFor();
    await frame();
    assert.equal(await find('#messages').getAttribute('data-thread-id'), '');
    assert.equal(await find('#messages .message-card, #reply textarea').count(), 0);
    assert(await find('#topic-title').isVisible() && await find('#topic-views').isVisible());
    assert(!await find('#thread-line').getAttribute('d'));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function menu(key, node = find('#thread-title:visible, #held-more:visible').first()) {
    await frame();
    await node.press('Shift+F10');
    if (key === 'window') await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
    await press(find('[role=menu] [data-command="' + key + '"]'));
  }
  async function closeByKey(popup, shortcut) {
    // The child can close on keydown before the driver sends keyup.
    const press = popup.locator('#thread-title').press(shortcut).catch(error => {
      if (!popup.isClosed() || !/Target page, context or browser has been closed/.test(error.message)) throw error;
    });
    await Promise.all([popup.waitForEvent('close', { timeout: 8000 }), press]);
    assert(browser.isConnected() && !page.isClosed());
  }
  async function untilFocused(node) {
    await node.waitFor();
    await page.waitForFunction(element => document.activeElement === element, await node.elementHandle());
  }
  const focused = node => node.evaluate(element => element === document.activeElement);
  async function checkRowMenus() {
    const { garden, newest, oldest, filed } = await post('menus-' + width);
    await checkDelayedFocus(browser, origin, width, { garden, oldest, newest });
    await page.addInitScript(inspectClipboard);
    async function checkTargets(id, withTime) {
      const link = row(id);
      await link.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frame();
      if (!phone) await link.hover();
      const hit = await link.evaluate((a, withTime) => {
        const box = a.getBoundingClientRect(), button = a.querySelector('.rail-actions');
        const rect = button.getBoundingClientRect();
        function center(el) {
          const r = el.getBoundingClientRect();
          return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
        }
        const parts = withTime ? ['span', 'small'] : ['span'];
        return {
          inside: rect.left >= box.left && rect.right <= box.right && rect.top >= box.top && rect.bottom <= box.bottom,
          visible: getComputedStyle(button).opacity === '1' && getComputedStyle(button, '::after').content !== 'none',
          menu: center(button),
          separate: parts.every(tag => {
            const part = a.querySelector(tag);
            return part.getBoundingClientRect().right <= rect.left && center(part);
          }),
          width: rect.width, height: rect.height,
        };
      }, withTime);
      assert(hit.inside && hit.visible && hit.menu && hit.separate, JSON.stringify({ width, id, hit }));
      if (phone) assert(hit.width === 44 && hit.height >= 44, JSON.stringify(hit));
    }
    async function checkCopy(id, suffix = '') {
      await find('[role=menu]').waitFor({ state: 'hidden' });
      await page.evaluate(() => { window.copied = null; });
      await press(row(id).locator('.rail-actions'));
      const copy = find('[role=menu] [data-command=link]');
      await copy.waitFor();
      await row(id).and(find('[aria-expanded=true]')).waitFor();
      await picture((id === newest ? 'first-menu' : 'last-menu') + suffix);
      await press(copy);
      await page.waitForFunction(() => window.copied);
      assert.equal(await page.evaluate(() => window.copied), origin + '/clew/?' + new URLSearchParams({ topic: garden, message: id }));
    }
    async function openAndClose(id, part) {
      await press(row(id).locator(part));
      await ready(id);
      await press(arrow);
      await checkTopic();
      await row(id).waitFor();
    }
    // A confirmed grouped row has a holder or an empty state slot instead
    // of a date. Keep the date hit check on the existing calendar fallback.
    const calendar = async route => {
      const request = route.request().postDataJSON();
      const { name, args } = request;
      if (args?.topic_id !== garden || !['topic_opening', 'topic_dossiers', 'topic_open_dossiers'].includes(name))
        return route.fallback();
      const response = await route.fetch(), json = await response.json();
      const dossiers = name === 'topic_open_dossiers' ? json.items : (json.feed ?? json).dossiers;
      for (const dossier of dossiers ?? []) delete dossier.hands;
      await route.fulfill({ response, json });
    };
    async function openList() {
      await go(garden, oldest);
      await ready(oldest);
      await press(arrow);
      await checkTopic();
      await rows.nth(2).waitFor();
    }
    await page.route('**/api/view', calendar);
    try { await openList(); }
    catch (error) {
      await page.unroute('**/api/view', calendar);
      throw error;
    }
    assert.equal(await rows.first().getAttribute('data-thread-id'), newest);
    assert.equal(await rows.last().getAttribute('data-thread-id'), oldest);
    assert.equal(await row(oldest).locator('small').innerText(), 'Yesterday');
    for (const id of [newest, oldest]) await checkTargets(id, true);
    if (phone) {
      // Hold the pointer over the label until the mobile menu opens.
      const first = rows.first(), label = await first.locator('span').boundingBox();
      assert.equal(await first.evaluate(el => {
        const style = getComputedStyle(el);
        return style.userSelect || style.webkitUserSelect;
      }), 'none');
      await page.mouse.move(label.x + 8, label.y + label.height / 2);
      await page.mouse.down();
      try { await find('[role=menu]').waitFor(); } finally { await page.mouse.up(); }
      assert.equal(await first.getAttribute('aria-expanded'), 'true');
      assert(await page.evaluate(() => document.getSelection().isCollapsed));
      await page.keyboard.press('Escape');
      await find('[role=menu]').waitFor({ state: 'hidden' });
      await checkTopic();
    } else {
      const visibleMenus = () => rows.evaluateAll(links => links.filter(link =>
        getComputedStyle(link.querySelector('.rail-actions')).opacity === '1').map(link => link.dataset.threadId));
      await page.mouse.move(1, 1);
      await rows.first().press('Shift+F10');
      await find('[role=menu]').waitFor();
      await page.keyboard.press('Escape');
      assert(await rows.first().evaluate(el => el.matches(':focus-visible')));
      assert.deepEqual(await visibleMenus(), [newest]);
      await rows.last().hover();
      assert(await focused(rows.first()));
      assert.deepEqual(await visibleMenus(), [oldest]);
      await picture('row-hover');
      await page.mouse.move(1, 1);
      assert.deepEqual(await visibleMenus(), [newest]);
    }
    await picture('row-menus');
    for (const id of [newest, oldest]) {
      await checkCopy(id);
      await openAndClose(id, 'small');
      await openAndClose(id, 'span');
    }
    await page.unroute('**/api/view', calendar);
    await openList();
    for (const id of [newest, oldest]) {
      await row(id).and(find('[data-hands=none]')).waitFor();
      assert.equal(await row(id).locator('small').textContent(), '');
      await checkTargets(id, false);
      await checkCopy(id, '-grouped');
      await openAndClose(id, 'span');
    }
    // Filed rows have no timestamp. Check the menu bounds and title independently.
    await go(filed);
    await checkTopic();
    await past.nth(3).waitFor();
    assert.deepEqual(await find('#topic-past h2').allTextContents(), ['Done', 'Archived']);
    const ids = await order(past);
    assert.equal(ids.length, 4);
    for (const id of ids) {
      await checkTargets(id, false);
      if (id === ids[0]) await picture('filed-menus');
      await openAndClose(id, 'span');
    }
  }
  try {
    if (width === 1280) {
      // The first press must survive the deferred actions import.
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/menus.mjs', async route => { await gate; await route.continue(); }, { times: 1 });
      try {
        await go(active, prior);
        await ready(prior);
        await find('#thread-title').press('Meta+ArrowRight');
      } finally { release(); }
    } else {
      await go(active, prior);
      await ready(prior);
      await press(arrow);
    }
    await checkTopic();
    await row(kept).waitFor();
    assert.deepEqual(await order(rows), [latest, kept, prior]);
    assert(await focused(row(prior)));
    assert.equal(await toast.count(), 0);
    assert.equal(await row(latest).getAttribute('data-hands'), 'none');
    assert.equal(await row(latest).locator('small').textContent(), '');
    await picture('active');
    await press(row(kept));
    await ready(kept);
    await menu('close-thread');
    await checkTopic();
    await row(kept).waitFor();
    assert(await focused(row(kept)));
    await page.keyboard.press('Enter');
    await ready(kept);
    await find('#thread-title').press('Meta+ArrowRight');
    await checkTopic();
    assert.equal(writes.length, 0);
    await visits.reload();
    await checkTopic();
    await post('arrival');
    await row(prior).locator('strong').filter({ hasText: /new/ }).waitFor({ timeout: 15000 });
    await checkTopic();
    assert.equal((await order(rows))[0], prior);
    await go(former);
    await checkTopic();
    await row(only).waitFor();
    assert(await focused(row(only)));
    assert(!await find('#topic-finished').isVisible());
    await press(row(only));
    await ready(only);
    await press(arrow);
    await checkTopic();
    await row(only).waitFor();
    assert.equal(writes.length, 0);
    await go(none, last);
    await ready(last);
    const draft = 'Keep these notes about the garden.';
    await box.fill(draft);
    await box.blur();
    const line = find('#messages .message-card').last();
    await line.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frame();
    const before = (await line.boundingBox()).y;
    await page.keyboard.press('Shift+Meta+ArrowRight');
    await toast.getByText('Marked done').waitFor();
    await checkTopic();
    await past.nth(19).waitFor();
    assert(await focused(create));
    assert.deepEqual(await order(past), [last, ...done.slice(0, 9), ...archive.slice(0, 10)]);
    assert.equal(await find('#topic-past a small:visible').count(), 0);
    assert(await past.evaluateAll(links => links.every(link => {
      const title = link.firstElementChild.getBoundingClientRect();
      const box = link.getBoundingClientRect(), style = getComputedStyle(link);
      return Math.abs(title.width - box.width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) < 1;
    })), 'Filed titles should use the full row');
    await picture('finished');
    await press(undo);
    await ready(last);
    await frame();
    assert.equal(await box.inputValue(), draft);
    const after = (await line.boundingBox()).y;
    assert(Math.abs(before - after) < 1, JSON.stringify({ before, after }));
    assert.equal(writes[1].args.undo_done, writes[0].operation_id);
    await page.route(origin + '/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'stack.aside') return route.continue();
      await route.fulfill({ json: { ...request, recorded: true, result: null, status: 'rejected',
        error: { code: 'REVISION_CONFLICT', message: 'This thread already changed.' } } });
    });
    await menu('aside');
    await find('.fold-note').filter({ hasText: 'This thread already changed.' }).waitFor();
    await ready(last);
    assert.equal(await box.inputValue(), draft);
    await page.unrouteAll({ behavior: 'wait' });
    await find('#messages .message-card').last().press('Control+Meta+ArrowRight');
    await toast.getByText('Archived').waitFor();
    await checkTopic();
    await press(undo);
    await ready(last);
    assert.equal(await box.inputValue(), draft);
    await menu('mark-done');
    await toast.getByText('Marked done').waitFor();
    const since = Date.now();
    await checkTopic();
    await past.nth(19).waitFor();
    const firstPage = await order(past);
    assert.deepEqual(firstPage, [last, ...done.slice(0, 9), ...archive.slice(0, 10)]);
    await press(find('#topic-past [data-more=Done]'));
    await row(done.at(-1)).waitFor();
    assert.deepEqual(await order(past), [...firstPage.slice(0, 10), ...done.slice(9), ...firstPage.slice(10)]);
    await press(find('#topic-past [data-more=Archived]'));
    await row(archive.at(-1)).waitFor();
    assert.deepEqual(await order(past), [last, ...done, ...archive]);
    await toast.waitFor({ state: 'detached', timeout: 10500 });
    const duration = Date.now() - since;
    assert(duration > 7300 && duration < 10000, String(duration));
    await go(none);
    await checkTopic();
    await press(row(last));
    await ready(last);
    assert.match(await find('#thread-people').innerText(), /^Done/);
    await press(arrow);
    await checkTopic();
    await row(last).waitFor();
    assert(await focused(row(last)));
    await go(none, done.at(-1));
    await ready(done.at(-1));
    assert.match(await find('#thread-people').innerText(), /^Done/);
    for (const [id, shortcut, words, label] of [
      [last, 'Shift+Meta+ArrowRight', 'Already done', 'Reopen'],
      [archive.at(-1), 'Control+Meta+ArrowRight', 'Already archived', 'Bring back'],
    ]) {
      if (id === last) {
        await go(none);
        await checkTopic();
        await press(row(last));
      } else await go(none, id);
      await ready(id);
      const count = writes.length;
      const title = find('#thread-title:visible, #held-more:visible').first();
      await title.press(shortcut);
      await toast.getByText(words).waitFor();
      assert.equal(writes.length, count);
      if (width === 1440) await picture(id === last ? 'already-done' : 'already-archived');
      await title.press('Shift+F10');
      const restore = find('[role=menu] [data-command=reopen]').filter({ hasText: label });
      await restore.waitFor();
      if (id === last) {
        await page.keyboard.press('Escape');
        await press(toast.getByText(label));
      } else await press(restore);
      await find('#thread-people').filter({ hasText: /^(Done|Archived) ·/ }).waitFor({ state: 'hidden' });
      assert.equal(writes.length, count + 1);
      assert.equal(writes.at(-1).args.through, null);
      assert(Number.isInteger(writes.at(-1).expected.place_revision));
      await ready(id);
      await press(arrow);
      await checkTopic();
      await find('#topic-active a[data-thread-id="' + id + '"]').waitFor();
    }
    await go(never);
    await checkTopic();
    assert(await focused(create));
    assert.equal(await find('#topic-finished').isVisible(), false);
    assert.equal(await past.count(), 0);
    await picture('never');
    await press(create);
    await box.waitFor();
    assert.equal(await box.inputValue(), '');
    assert.equal(await find('#topic-list').isVisible(), false);
    await go(active, latest);
    await ready(latest);
    if (!phone) {
      const draft = 'Keep this separate reply.';
      await box.fill(draft);
      const other = find('#threads a[data-thread-id="' + prior + '"]');
      // The receipt and notice can precede the list refresh. Confirm
      // removal before Undo so the next menu targets the restored row.
      await menu('aside', other);
      await toast.getByText('Archived').waitFor();
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      await other.waitFor({ state: 'detached' });
      await press(undo);
      await toast.waitFor({ state: 'detached' });
      await other.waitFor();
      await ready(latest);
      // A popup for a different thread must return its receipt without
      // replacing the opener's selection or draft, including on Undo.
      const [alternate] = await Promise.all([page.waitForEvent('popup'), menu('window', other)]);
      const otherWindow = watchPage(alternate);
      await alternate.locator('#reply[data-journal=ready] textarea').waitFor();
      await closeByKey(alternate, 'Shift+Meta+ArrowRight');
      await toast.getByText('Marked done').waitFor();
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      await other.waitFor({ state: 'detached' });
      await press(undo);
      await toast.waitFor({ state: 'detached' });
      await other.waitFor();
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      assert.deepEqual(otherWindow.failures(), []);
      const [child] = await Promise.all([page.waitForEvent('popup'), menu('window')]);
      const monitor = watchPage(child);
      await child.locator('#reply[data-journal=ready] textarea').waitFor();
      await closeByKey(child, 'Meta+ArrowRight');
      await checkTopic();
      await press(row(latest));
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      assert.deepEqual(monitor.failures(), []);
    }
    // One focus, three consecutive presses, including Today's Keep row.
    await go(active, latest);
    await ready(latest);
    await press(arrow);
    await checkTopic();
    await row(kept).waitFor();
    if (!phone) {
      const rail = find('#threads a[data-thread-id]');
      const ids = await order(rail);
      assert.equal(ids.length, 3);
      await rail.nth(1).press('Shift+Meta+ArrowRight');
      await untilFocused(rail.last());
      assert.equal(await rail.last().getAttribute('data-thread-id'), ids[2]);
      await press(undo);
      await rail.nth(2).waitFor();
    }
    const activeIds = await order(rows);
    assert.deepEqual(new Set(activeIds), new Set([latest, prior, kept]));
    await rows.first().focus();
    for (const [index, id] of activeIds.entries()) {
      const next = activeIds[index + 1];
      await page.keyboard.press('Shift+Meta+ArrowRight');
      await find('#topic-active a[data-thread-id="' + id + '"]').waitFor({ state: 'detached' });
      await untilFocused(next ? row(next) : create);
      assert.equal(writes.at(-1).target.message_id, id);
    }
    await find('#topic-finished').filter({ hasText: 'Everything here is done' }).waitFor();

    // No implicit history growth. More only fetched a preview. Its two
    // oldest threads are outside the original reader message set.
    await go(many);
    await arrow.waitFor();
    await press(arrow);
    await checkTopic();
    assert.equal(await row(oldest).count(), 0);
    const more = find('#topic-active [data-more=Open]');
    for (let i = 0; i < 3 && !await row(oldest).count(); i++) {
      const shown = await order(rows);
      await press(more);
      await find('#topic-active [data-more=Open]:disabled').waitFor({ state: 'hidden' });
      // An older page can add rows to a group above the last visible
      // group. Keep the old rows in order and append within each group.
      const expanded = await order(rows);
      assert.deepEqual(expanded.filter(id => shown.includes(id)), shown);
      assert.equal(new Set(expanded).size, expanded.length);
      for (const hands of ['yours', 'theirs', 'answered', 'none']) {
        const ids = await order(find('#topic-active a[data-hands="' + hands + '"]'));
        const prior = ids.filter(id => shown.includes(id));
        assert.deepEqual(ids.slice(0, prior.length), prior);
      }
    }
    await row(oldest).waitFor();
    assert.equal(await row(oldest).getAttribute('data-hands'), 'yours');
    // The self-reply puts the oldest row first, above Other threads.
    // Filing follows the visible neighbour. Storage stays at the end.
    const grouped = await order(rows);
    assert.equal(grouped[0], oldest);
    assert.equal(grouped.at(-1), second);
    const neighbour = grouped[1];
    const lookup = req => req.url() === origin + '/api/view' &&
      req.postDataJSON().args?.message_ids?.[0] === oldest;
    const reads = [];
    page.on('request', req => { if (lookup(req)) reads.push(req.postDataJSON()); });
    await page.route(origin + '/api/view', async route => {
      if (!lookup(route.request())) return route.continue();
      await route.abort();
    });
    const beforeRefusal = writes.length;
    await row(oldest).press('Shift+Meta+ArrowRight');
    await find('.fold-note').filter({ hasText: 'Couldn’t confirm this thread' }).waitFor();
    assert.equal(writes.length, beforeRefusal);
    assert(await focused(row(oldest)));
    await page.unrouteAll({ behavior: 'wait' });
    reads.length = 0;
    await page.keyboard.press('Shift+Meta+ArrowRight');
    await row(oldest).waitFor({ state: 'detached' });
    await untilFocused(row(neighbour));
    assert.equal(reads.length, 1);
    assert.equal(writes.at(-1).args.through, through);
    assert.equal(writes.at(-1).args.done, true);
    await page.keyboard.press('Control+Meta+ArrowRight');
    await row(neighbour).waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).target.message_id, neighbour);
    assert.equal(writes.at(-1).args.done, undefined);
    await row(second).press('Control+Meta+ArrowRight');
    await row(second).waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).target.message_id, second);
    assert.equal(writes.at(-1).args.done, undefined);
    await toast.getByText('Archived').waitFor();
    if (width === 1440) {
      // Hold the response after Core has acted. An older Undo must not
      // consume a newer toast, reopen A or close a new composition.
      for (const compose of [false, true]) {
        const root = await rows.first().getAttribute('data-thread-id');
        await press(rows.first());
        await ready(root);
        await find('#thread-title').press('Shift+Meta+ArrowRight');
        await toast.getByText('Marked done').waitFor();
        await checkTopic();
        const gate = Promise.withResolvers(), held = Promise.withResolvers();
        const isUndo = req => req.url() === origin + '/api/command' && req.postDataJSON().kind === 'stack.aside' &&
          req.postDataJSON().args.through === null;
        await page.route(origin + '/api/command', async route => {
          if (!isUndo(route.request())) return route.continue();
          const response = await route.fetch();
          held.resolve();
          await gate.promise;
          await route.fulfill({ response });
        });
        const reply = page.waitForResponse(response => isUndo(response.request()));
        try {
          await press(undo);
          await Promise.race([held.promise, reply.then(() => { throw Error('Undo was not held'); })]);
          if (compose) {
            await page.keyboard.press('Alt+d');
            await box.fill('Do not replace this new draft');
          } else {
            await rows.first().press('Control+Meta+ArrowRight');
            await toast.getByText('Archived').waitFor();
          }
        } finally { gate.resolve(); }
        await (await reply).finished();
        await page.unrouteAll({ behavior: 'wait' });
        await frame();
        if (compose) assert.equal(await box.inputValue(), 'Do not replace this new draft');
        else {
          await checkTopic();
          assert(await toast.getByText('Archived').isVisible());
          await press(undo);
          await toast.waitFor({ state: 'detached' });
        }
      }
    }
    if (phone || width === 1280) await checkRowMenus();
    assert.deepEqual(visits.failures(), []);
    return { width, phone, duration, before, after, standalone: !phone, filed: writes.length };
  } catch (error) {
    console.error({ width, errors: visits.failures(), writes: writes.map(w => w.args), body: (await find('body').innerText()).slice(-550) });
    await picture('failure');
    throw error;
  } finally { await page.close(); }
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'topic-page-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-topic-page.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1440,1280,390]) {
      const result = await exercise(browser, origin, width, async topic => {
        host.stdin.write(topic + '\n');
        return JSON.parse((await lines.next()).value);
      });
      console.log(JSON.stringify({ engine:engine.name(), version:browser.version(), ...result }));
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
