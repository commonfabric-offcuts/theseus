import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, ...options] = process.argv.slice(2);
assert.ok(out);
const starsOnly = options.includes('--stars');
const orderPreview = options.includes('--order');
await mkdir(out, { recursive: true });
const engine = options.includes('--webkit') ? 'webkit' : 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { cases: [] };
function pauseRead() {
  let release, capture;
  const wait = new Promise(resolve => { release = resolve; });
  const captured = new Promise(resolve => { capture = resolve; });
  return { wait, release, captured, capture };
}
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'open-field-dossiers';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
  let sequence = 0;
  const commit = async request => {
    const answer = await control({ ...request, operation_id: 'open-dossiers-' + ++sequence });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const post = async (body, extra = {}) => (await commit({ method: 'agent_message', topic_id: topic, sender: agent,
    source: 'topic', body, read: true, divergence_reason: 'A distinct field record.', ...extra })).message_id;
  const titles = Array.from({ length: 47 }, (_, n) => [
    'Trail survey', 'Water gauge', 'Bridge inspection', 'Survey route', 'Field equipment',
  ][n % 5] + ' ' + String(n + 1).padStart(2, '0'));
  const roots = [];
  for (const [n, title] of titles.entries()) roots.push(await post(title + '\n\nKeep this field detail in the feed.', { join: n === 0 }));
  const starred = await post('Creek crossing');
  const decision = await post('Weekend trail map', { sender: 'person' });
  const checked = await post('Route markers');
  const delivered = await post('The rail signs are ready.', { reply_to: decision, reply_without_quote: 'An update on the trail map.' });
  const pending = await post('Footbridge access');
  const star = (message_id, starred) => commit({ method: 'stack_act', sender: actor, message_id, kind: 'message.star', args: { starred } });
  await star(starred, true);
  await commit({ method: 'stack_act', sender: agent, message_id: decision, kind: 'stack.birth',
    args: { reply_id: delivered, nature: 'feature', stands: 'Check the trail map before the next visit.', done_when: 'The map is ready to hand out.' } });
  await commit({ method: 'stack_act', sender: agent, message_id: decision, kind: 'stack.cover',
    args: { payload: { kind: 'preview', message_id: delivered, text: 'Trail map' } } });
  await commit({ method: 'stack_act', sender: actor, message_id: pending, kind: 'stack.cover',
    args: { waiting: [{ text: 'Pick a route across the creek', default: 'Take the upper trail' }] } });
  const fresh = await post('Rain gauge readings', { addressees: [actor], read: false });
  const starredNew = await post('North gate inspection', { addressees: [actor], read: false });
  await star(pending, true);
  await star(starredNew, true);
  const marks = await control({ method: 'mark', message_ids: [starredNew, pending], marked: true,
    operation_id: 'open-dossiers-mark-starred-new' });
  assert.deepEqual(marks.map(item => item.marked), [true, true]);
  const thumbs = new Map();
  const react = async message_id => {
    const thumbed = !thumbs.get(message_id);
    await commit({ method: 'agent_thumb', sender: actor, message_id, thumbed });
    thumbs.set(message_id, thumbed);
  };
  const view = (name, args) => control({ method: 'agent_view', actor, name, args: { topic_id: topic, ...args } });
  const total = (await view('topic_open_dossiers')).counts.open;
  assert.equal(total, 54);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  const cells = options.includes('--previews') ? [[1280, 'light', 'bookends'], [390, 'dark', 'bookends']] : options.includes('--quick') ? [[1280, 'light', 'bookends'], [390, 'light', 'bookends']] :
    [1280, 390].flatMap(width => ['light', 'dark'].flatMap(scheme => ['bookends', 'paper'].map(look => [width, scheme, look])));
  for (const [width, colorScheme, look] of cells) {
    const phone = width === 390, key = [width, colorScheme, look].join('-'), requests = [], pageErrors = [];
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') requests.push(request.postDataJSON());
    });
    let head = pauseRead(), morePages = pauseRead(), failHead = false;
    const name = 'topic_open_dossiers';
    const roster = request => new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name === name;
    await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      if (query.name === name) {
        if (!query.args.cursor && failHead) {
          return route.fulfill({ status: 200, json: { error: { code: 'FIXTURE', message: 'The fixture refused this read.' } } });
        }
        const gate = query.args.cursor ? morePages : head;
        if (gate) {
          const response = await route.fetch();
          gate.capture();
          await gate.wait;
          return route.fulfill({ response });
        }
      }
      await route.continue();
    });
    const box = page.locator('#open-dossiers-popup');
    const title = page.locator('#open-dossiers-count');
    const rail = page.locator('#things .things-sec[data-key=dossiers]');
    const row = (from, id) => from.locator(`button[data-open-dossier="${id}"]`);
    const section = id => page.locator(`#messages .reply-stack[data-stack="${id}"]`);
    const snap = suffix => page.screenshot({ path: join(out, key + '-' + suffix + '.png'), animations: 'disabled' });
    const press = locator => phone ? locator.tap() : locator.click();
    const layout = from => from.evaluate(el => {
      const status = el.querySelector('.open-dossiers-status');
      const more = el.querySelector('.open-dossiers-more');
      return { height: el.getBoundingClientRect().height,
        rows: el.querySelectorAll('[data-open-dossier]').length,
        status: status.hidden ? '' : status.textContent,
        more: more.hidden ? '' : more.textContent };
    });
    const refresh = async (from, message, suffix) => {
      const before = await layout(from);
      assert.equal(before.status, '');
      head = pauseRead();
      const requested = page.waitForRequest(request => roster(request) && !request.postDataJSON().args.cursor);
      await react(message);
      await requested;
      assert.deepEqual(await layout(from), before, 'the rendered surface stays steady during a reaction refresh');
      if (look === 'bookends') await snap(suffix);
      const received = page.waitForResponse(response => roster(response.request()));
      head.release();
      head = null;
      await (await received).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return before;
    };
    const checkStars = async (from, folders = false) => {
      for (const [id, state] of [[starred, ''], [pending, 'waiting'], [starredNew, 'new']]) {
        const target = row(from, id);
        await target.waitFor();
        const appearance = await target.evaluate(button => {
          const mark = button.querySelector('.open-dossier-mark');
          const title = button.querySelector('.open-dossier-title');
          const color = document.createElement('span');
          color.style.color = 'var(--stack-star, var(--warn))';
          title.append(color);
          const expectedColor = getComputedStyle(color).color;
          color.remove();
          const star = getComputedStyle(title, '::before');
          const folder = mark.querySelector('[data-glyph=dossier]');
          const path = folder?.querySelector('path');
          return { mark: mark.dataset.state, markText: mark.textContent, star: star.content,
            color: star.color, expectedColor, folder: folder?.getBoundingClientRect().width ?? null,
            fill: path && getComputedStyle(path).fill };
        });
        assert.equal(appearance.mark, folders ? state || 'read' : state);
        assert.equal(appearance.folder, folders ? 14 : null);
        if (folders) assert.equal(appearance.fill === 'none', !state);
        assert.equal(appearance.markText, '');
        assert.match(appearance.star, /★/, 'the title shows the star next to any left mark');
        assert.equal(appearance.color, appearance.expectedColor);
        assert.match(await target.getAttribute('aria-label'), /\bstarred\b/);
      }
      const plain = row(from, roots.at(-1));
      assert.equal(await plain.locator('.open-dossier-title').evaluate(title => getComputedStyle(title, '::before').content), 'none');
    };
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await title.waitFor();
      assert.equal(await title.textContent(), `(${total})`);
      assert.equal(await section(roots[5]).count(), 0);
      const partial = await page.locator('.topic-dossier-count').textContent();
      assert.match(partial, new RegExp(`^\\d+ of ${total} shown$`));
      assert.ok(Number.parseInt(partial) < total);
      await press(title);
      await box.waitFor();
      await box.getByText('Loading open dossiers…').waitFor();
      if (!phone && colorScheme === 'light' && look === 'bookends') await snap('initial-loading');
      head.release();
      head = null;
      await row(box, starred).waitFor();
      assert.equal(await box.locator('button[data-open-dossier]').count(), 40);
      assert.equal(await box.getAttribute('open'), '');
      assert.equal(await title.getAttribute('aria-expanded'), 'true');
      assert.equal(await box.evaluate(el => el.matches(':modal')), phone);
      await checkStars(box);
      assert.equal(await row(box, pending).locator('.open-dossier-detail').textContent(), 'Waiting on you');
      if (!phone) assert.ok((await title.boundingBox()).y < (await box.boundingBox()).y);
      await snap('title-list');
      const popupDuringRefresh = starsOnly ? null : await refresh(box, fresh, 'refresh-popup');
      if (!starsOnly && !phone && colorScheme === 'light' && look === 'bookends') {
        const more = box.getByRole('button', { name: `Show ${total - 40} more` });
        failHead = true;
        await react(checked);
        await box.getByText('Could not load open dossiers.').waitFor();
        assert.equal(await box.locator('button[data-open-dossier]').count(), 40);
        failHead = false;
        await box.getByRole('button', { name: 'Try again' }).click();
        await more.waitFor();

        head = pauseRead();
        const background = page.waitForRequest(request => roster(request) && !request.postDataJSON().args.cursor);
        await react(checked);
        await background;
        assert.equal((await layout(box)).more, `Show ${total - 40} more`);
        const beforeMore = requests.length;
        const requestedMore = page.waitForRequest(request => roster(request) && Boolean(request.postDataJSON().args.cursor));
        await more.click();
        await box.getByText(`Loading ${total - 40} more…`).waitFor();
        head.release();
        head = null;
        await requestedMore;
        await morePages.captured;
        await box.locator('.open-dossiers-list').evaluate(list => { list.scrollTop = list.scrollHeight; });
        await snap('loading-more');
        const update = await post('The gauge matches this morning’s reading.', {
          reply_to: fresh, reply_without_quote: 'A new observation for the existing dossier.',
        });
        await section(fresh).locator(`[data-id="${update}"]`).first().waitFor({ state: 'attached' });
        const reaction = page.waitForRequest(request => new URL(request.url()).pathname === '/api/view' &&
          request.postDataJSON().name === 'reactions' && request.postDataJSON().args.message_id === fresh);
        await react(fresh);
        await reaction;
        morePages.release();
        morePages = null;
        await row(box, roots[0]).waitFor();
        const pages = requests.slice(beforeMore).filter(request => request.name === name);
        const refreshed = pages.findIndex(request => !request.args.cursor);
        assert.ok(refreshed > 0 && pages.slice(refreshed + 1).some(request => request.args.cursor),
          'a single press continues from the refreshed head page');
        const firstPage = await view(name, { limit: 40 });
        const nextPage = await view(name, { limit: 40, cursor: firstPage.next_cursor });
        const ids = await box.locator('button[data-open-dossier]').evaluateAll(rows => rows.map(row => row.dataset.openDossier));
        assert.equal(ids.length, total);
        assert.deepEqual(ids, [...firstPage.items, ...nextPage.items].map(row => row.root_id));
        assert.equal(await row(box, decision).locator('.open-dossier-detail').textContent(), 'Feature · Delivered');
        report.paginationRefresh = { count: ids.length, pages: pages.map(request => request.args) };
        morePages = pauseRead();
        const replay = page.waitForRequest(request => roster(request) && Boolean(request.postDataJSON().args.cursor));
        const expanded = await layout(box);
        await react(checked);
        await replay;
        assert.deepEqual(await layout(box), expanded, 'a multi-page refresh preserves all rendered rows');
        morePages.release();
        morePages = null;
      }
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'hidden' });
      assert.equal(await title.evaluate(button => button === document.activeElement), true);
      if (phone) await page.locator('#things-open').tap();
      await rail.waitFor();
      await row(rail, starred).waitFor();
      assert.equal(await rail.locator('summary .sum').textContent(), String(total));
      assert.equal(await rail.evaluate(part => part.parentElement.firstElementChild === part), true);
      await checkStars(rail, true);
      assert.equal(await row(rail, pending).locator('.open-dossier-detail').textContent(), 'Waiting on you');
      assert.match(await row(rail, pending).getAttribute('aria-label'), /waits on you, \d+ new/);
      await snap('rail');
      if (orderPreview) {
        const first = await view(name, { limit: 40 });
        const next = await view(name, { limit: 40, cursor: first.next_cursor });
        const boundary = next.items[0];
        const fields = ['root_id', 'order_key', 'order_tie', 'seq', 'place_revision'];
        assert.deepEqual(first.next_order, Object.fromEntries(fields.map(field => [field, boundary[field]])));
        assert.equal(next.next_order, null);
        morePages.release();
        morePages = null;
        await press(rail.locator('.open-dossiers-more'));
        await row(rail, boundary.root_id).waitFor();
        const ids = await rail.locator('button[data-open-dossier]').evaluateAll(rows => rows.map(each => each.dataset.openDossier));
        assert.deepEqual(ids, [...first.items, ...next.items].map(each => each.root_id));
        await row(rail, boundary.root_id).scrollIntoViewIfNeeded();
        await snap('order-boundary');
      }
      if (!phone && engine === 'chromium') {
        await page.emulateMedia({ forcedColors: 'active' });
        const appearance = async id => row(rail, id).locator('.open-dossier-folder path').evaluate(path => {
          const { fill, strokeDasharray } = getComputedStyle(path);
          return { fill, strokeDasharray };
        });
        assert.equal((await appearance(starred)).fill, 'none');
        assert.notEqual((await appearance(starredNew)).fill, 'none');
        assert.notEqual((await appearance(pending)).strokeDasharray, 'none');
        await snap('rail-forced-colors');
        await page.emulateMedia({ forcedColors: 'none' });
      }
      if (starsOnly) {
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, look, verifiedStarsIn: ['popup', 'rail'] });
        continue;
      }
      const railDuringRefresh = await refresh(rail, starred, 'refresh-rail');
      if (!phone) {
        const target = row(rail, pending);
        await target.hover();
        assert.equal(await target.evaluate(el => getComputedStyle(el).borderTopColor),
          await target.locator('.open-dossier-detail').evaluate(el => getComputedStyle(el).color));
      }
      assert.equal(await section(roots[22]).count(), 0);
      const before = requests.length;
      await press(row(rail, roots[22]));
      await section(roots[22]).waitFor();
      await page.waitForFunction(id => document.activeElement.closest('#messages .reply-stack')?.dataset.stack === id, roots[22]);
      assert.ok(requests.slice(before).some(request => request.name === 'topic_messages' && request.args.dossier_id === roots[22]));
      assert.equal(requests.slice(before).some(request => request.name === 'topic_dossiers' && request.args.cursor), false);
      const jumpTop = (await section(roots[22]).locator('.stack-head').boundingBox()).y;
      assert.ok(jumpTop > -5 && jumpTop < 65, `header is at the top (${jumpTop})`);
      await page.waitForFunction(id => document.querySelector(`#things button[data-open-dossier="${id}"]`)?.getAttribute('aria-current') === 'true', roots[22]);
      if (phone) await page.locator('#things-open').tap();
      if (colorScheme === 'light' && look === 'bookends') {
        const archiveRoot = phone ? decision : checked;
        if (phone) {
          morePages?.release();
          morePages = null;
          const more = rail.locator('.open-dossiers-more').filter({ hasText: `Show ${total - 40} more` });
          await more.tap();
          await row(rail, roots[0]).waitFor();
        }
        const target = row(rail, archiveRoot);
        await target.scrollIntoViewIfNeeded();
        if (phone) {
          const cdp = await context.newCDPSession(page);
          const { x, y, width, height } = await target.boundingBox();
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
          await page.getByRole('menu', { name: 'This message' }).waitFor();
          // Let the explicit Archive press select the menu item.
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        } else await target.click({ button: 'right' });
        const menu = page.getByRole('menu', { name: 'This message' });
        await menu.waitFor();
        const archive = menu.locator('[data-menu-key="aside"]');
        assert.equal(await archive.count(), 1, 'the shared Archive action is present');
        assert.equal(await menu.locator('[data-menu-key="star"]').count(), 1);
        for (const label of ['Copy link', 'Move to trash'])
          assert.equal(await menu.getByRole('menuitem', { name: label, exact: true }).count(), 1, label);
        await snap('dossier-menu');
        await archive.click();
        await row(rail, archiveRoot).waitFor({ state: 'detached' });
        await page.waitForFunction(count => document.querySelector('#open-dossiers-count').textContent === `(${count})`, total - 1);
        await snap('archived');
        await post('The work was finished this morning.', { reply_to: archiveRoot, reply_without_quote: 'Field work update.' });
        await row(rail, archiveRoot).waitFor();
        await page.waitForFunction(count => document.querySelector('#open-dossiers-count').textContent === `(${count})`, total);
        await snap('returned');
      }
      assert.deepEqual(pageErrors, []);
      report.cases.push({ width, colorScheme, look, total, partial, jumpTop, fresh, popupDuringRefresh, railDuringRefresh,
        rosterReads: requests.filter(request => request.name === name).map(request => request.args) });
    } catch (error) {
      await snap('failure').catch(() => {});
      report.failure = { key, error: error.stack, pageErrors, requests: requests.slice(-24) };
      throw error;
    } finally {
      head?.release();
      morePages?.release();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: browser ? !browser.isConnected() : null, fixture: await exit, errors: errors() };
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
