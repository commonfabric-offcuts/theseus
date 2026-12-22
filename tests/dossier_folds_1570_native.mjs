// Exercise the real projections, stored choices, touch controls and rendered rail.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before'), quick = process.argv.includes('--quick');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['archive-shelf.mjs', 'archive-controls.mjs', 'dossier-tag-panel.mjs', 'stack-feed.mjs', 'pane-keys.mjs', 'archive-shelf.css', 'rails.css']);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, before, cases: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, outlineKey, operation = 0;
async function seed(actor, done) {
  const topic_id = 'survey-' + done, ids = { done: [], archived: [] };
  const command = request => control({ operation_id: 'survey-' + ++operation, sender: actor, topic_id, ...request }).then(committed);
  const act = (kind, message_id, args) => command({ method: 'stack_act', kind, message_id, args });
  for (let i = 0; i < (done === 26 ? 53 : 25); ++i) {
    const key = i < done ? 'done' : 'archived';
    const result = await command({ method: 'agent_message', source: 'topic', read: true,
      body: 'Coastal survey ' + (i + 1), divergence_reason: 'Separate field note.' });
    ids[key].push(result.message_id);
  }
  const messages = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id, direction: 'before', limit: 100 } });
  for (const [key, rows] of Object.entries(ids)) for (const id of rows) {
    await act('stack.aside', id, { through: messages.items.find(row => row.id === id).seq, ...(key === 'done' && { done: true }) });
    await act('stack.tag', id, { name: 'Fieldwork', applied: true });
    if (rows.length === 1) await act('stack.tag', id, { name: 'Single', applied: true });
  }
  return { topic_id, ids };
}

async function check(origin, { topic_id, ids }, width, look) {
  const phone = width === 390, label = [topic_id, width, look].join('-');
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  await context.addInitScript(([mode, key]) => {
    localStorage.setItem('theseus-look', mode);
    localStorage.setItem(key, JSON.stringify({ w1: true }));
  }, [look, outlineKey]);
  const page = await context.newPage(), reads = [], errors = [], result = { label, reads, errors };
  report.cases.push(result);
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return;
    const { name, args } = request.postDataJSON();
    if (name === 'dossier_archive' || name === 'dossier_archive_by_tag') reads.push({ name, tag: args.name, fold: args.fold, cursor: args.cursor });
  });
  const activate = button => phone ? button.tap() : button.click();
  const rail = page.locator('#things'), shelf = rail.locator('.archive-shelf');
  const button = key => shelf.locator('[aria-controls="' + (key === 'done' ? 'done' : 'archive') + '-panel"]');
  const rows = key => shelf.locator('[data-fold="' + key + '"] .shelf-dossier');
  const tag = key => rail.locator('.tag-switch[data-tag-key="' + key + '"]');
  const badge = (key, n) => button(key).locator('.ol-footer-count').filter({ hasText: new RegExp('^' + n + '$') }).waitFor();
  const photo = async name => {
    if (phone && name !== 'failure') {
      await shelf.locator('.archive-shelf-head').evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(320); // Let the system tap feedback clear for the screenshot.
    }
    await page.screenshot({ path: join(output, label + '-' + name + '.png'), animations: 'disabled' });
  };
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await activate(page.locator('#things-open'));
    await shelf.waitFor();
    await tag('fieldwork').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (!before) for (const key in ids) await badge(key, ids[key].length);
  };
  const verifyRows = async key => {
    await rows(key).nth(ids[key].length - 1).waitFor();
    assert.deepEqual((await rows(key).evaluateAll(list => list.map(node => node.dataset.id))).sort(), [...ids[key]].sort());
    assert.equal(await rows(key).locator('.shelf-done').count(), 0);
    assert.equal(await rows(key).filter({ hasText: '✓ Done' }).count(), 0);
    assert.equal(await button(key).getAttribute('aria-expanded'), 'true');
  };
  const first = ids.done.length === 1 ? 'done' : 'archived', second = first === 'done' ? 'archived' : 'done';
  try {
    await page.goto(origin + '/?topic=' + topic_id);
    await ready();
    report.served ??= await verifyPencilBuild(page, build);
    if (before) {
      assert.equal(await button('done').count(), 0);
      await shelf.locator('.shelf-dossier').nth(23).waitFor({ state: 'attached' });
      assert.ok(reads.some(read => !read.fold));
      await activate(tag('fieldwork'));
      await rail.locator('.rail-tag-bar').waitFor();
      await page.waitForFunction(() => document.querySelector('.tag-switch[data-tag-key=fieldwork]')?.getAttribute('aria-pressed') === 'true');
      await page.waitForLoadState('networkidle');
      assert.ok(reads.some(read => read.name === 'dossier_archive_by_tag' && !read.fold));
      return;
    }
    assert.deepEqual(reads, []);
    assert.deepEqual(await shelf.locator('.archive-shelf-head > button:visible').evaluateAll(list => list.map(b => b.ariaLabel)),
      ['Done', 'Archived', 'Trash']);
    assert.equal(await shelf.getAttribute('data-view'), 'list');
    await page.locator('.ol-topics .ol-footer-control[aria-label^="Done,"]').first().waitFor({ state: 'attached' });
    result.styles = await page.evaluate(() => {
      const style = el => {
        const glyph = el.querySelector('svg'), badge = getComputedStyle(el.querySelector('.ol-footer-count'));
        const css = getComputedStyle(el);
        return [glyph.getAttribute('width'), glyph.innerHTML, getComputedStyle(glyph).width, badge.fontSize,
          badge.lineHeight, css.color, css.backgroundColor, css.minHeight];
      };
      return ['Done', 'Archived'].map(name => ['.ol-topics', '.archive-shelf'].map(area =>
        style(document.querySelector(area + ' .ol-footer-control[aria-label^="' + name + '"]'))));
    });
    for (const [left, right] of result.styles) {
      assert.deepEqual(right, left);
      assert.equal(right[0], '17');
      assert.equal(right[2], phone ? '20px' : '17px');
    }
    await shelf.scrollIntoViewIfNeeded();
    await photo('closed');
    for (const selected of [false, true]) {
      const start = reads.length;
      if (selected) {
        await activate(tag('fieldwork'));
        await rail.locator('.rail-tag-bar').waitFor();
        for (const key in ids) await badge(key, ids[key].length);
        assert.equal(await shelf.locator('.shelf-trash-toggle').isVisible(), false);
      }
      assert.equal(reads.length, start);
      for (const key of [first, second]) {
        const control = button(key);
        const style = () => control.evaluate(el => {
          const css = getComputedStyle(el);
          return [css.color, css.backgroundColor];
        });
        if (!phone) await page.mouse.move(0, 0);
        const rest = await style();
        if (!phone) await control.hover();
        const hover = await style();
        await activate(control);
        await verifyRows(key);
        const expanded = await style();
        assert.notEqual(expanded[1], rest[1]);
        if (!phone) {
          assert.notEqual(hover[0], rest[0]);
          assert.equal(hover[0], expanded[0]);
        }
        (result.states ??= []).push({ key, selected, rest, hover, expanded });
        assert.deepEqual(reads.slice(start).map(r => [r.name, r.fold, r.name === 'dossier_archive_by_tag' ? r.tag : null]),
          (key === first ? [first] : [first, second]).map(fold =>
            selected ? ['dossier_archive_by_tag', fold, 'Fieldwork'] : ['dossier_archive', fold, null]));
        if (key === first) {
          assert.equal(await button(second).getAttribute('aria-expanded'), 'false');
          assert.equal(await rows(second).count(), 0);
          await photo(selected ? 'tag' : 'single');
        }
      }
      await verifyRows(first);
      assert.equal(await shelf.locator('.ol-footer-count').filter({ hasText: /^0$/ }).count(), 0);
      await photo(selected ? 'tag-both' : 'both');
      await activate(button(second));
      await verifyRows(first);
      await activate(button(first));
    }
    if (first === 'done' && (quick || look === 'paper')) {
      // A rejected tag page must leave the successful Dock count usable.
      await page.waitForLoadState('networkidle');
      const start = reads.length;
      let failed = false;
      const failList = async route => {
        if (route.request().postDataJSON()?.name !== 'dossier_topic_tags') return route.continue();
        const response = await route.fetch();
        failed = true;
        await route.fulfill({ response, json: { ...await response.json(), topic_id: 'another-topic' } });
      };
      await page.route('**/api/view', failList);
      const retry = rail.locator('.tag-switch-more', { hasText: 'Retry' });
      try {
        await activate(tag('single'));
        await retry.waitFor();
        await badge('done', 1);
        await button('archived').waitFor({ state: 'hidden' });
        assert.equal(failed, true);
        await photo('retry');
      } finally {
        await page.unroute('**/api/view', failList);
      }
      if (phone) await retry.tap();
      else await retry.press('Enter');
      await retry.waitFor({ state: 'hidden' });
      assert.equal(reads.length, start);
      result.retried = true;
    } else await activate(tag('single'));
    await rail.locator('.rail-tag-bar').getByText('1 here', { exact: true }).waitFor();
    await badge(first, 1);
    await button(second).waitFor({ state: 'hidden' });
    assert.equal(await button(second).locator('.ol-footer-count').textContent(), '');
    await activate(rail.locator('.rail-tag-clear'));
    await badge(second, 24);
    await activate(button(first));
    await verifyRows(first);
    await activate(shelf.locator('.archive-view'));
    await activate(shelf.locator('[data-value=grid]'));
    assert.equal(await shelf.getAttribute('data-view'), 'grid');
    await photo('grid');
    await page.waitForLoadState('networkidle');
    const start = reads.length;
    await page.reload();
    await ready();
    await verifyRows(first);
    assert.equal(await button(second).getAttribute('aria-expanded'), 'false');
    assert.equal(await shelf.getAttribute('data-view'), 'grid');
    assert.deepEqual(reads.slice(start).map(r => r.fold), [first]);
    assert.deepEqual(errors, []);
  } catch (error) {
    result.failure = String(error);
    result.shelf = await shelf.evaluate(el => el.outerHTML.slice(0, 2048)).catch(() => null);
    await photo('failure').catch(() => {});
    throw error;
  } finally { await context.close(); }
}
async function checkPages(origin, { topic_id, ids }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage(), reads = report.paging = [];
  page.setDefaultTimeout(7000);
  page.on('request', request => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return;
    const { name, args } = request.postDataJSON();
    if (name === 'dossier_archive' || name === 'dossier_archive_by_tag') reads.push({ ...args, view: name });
  });
  try {
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => {
      window.pagingEvents = [];
      for (const name of ['focusin', 'keydown', 'click']) document.addEventListener(name, event => {
        window.pagingEvents.push([name, event.key, event.target.getAttribute('aria-label') ?? event.target.className, event.target.id]);
      }, true);
    });
    for (const tagged of [false, true]) {
      if (tagged) {
        await page.locator('.tag-switch[data-tag-key=fieldwork]').click();
        await page.locator('.rail-tag-bar').getByText('53 here', { exact: true }).waitFor();
      }
      await page.waitForLoadState('networkidle');
      const start = reads.length;
      const panel = key => page.locator('.archive-panel[data-fold="' + key + '"]');
      const toggle = key => page.locator('[aria-controls="' + (key === 'done' ? 'done' : 'archive') + '-panel"]');
      const rows = key => panel(key).locator('.shelf-dossier');
      for (const key of ['done', 'archived']) {
        await toggle(key).waitFor();
        await toggle(key).focus();
        await toggle(key).and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Enter');
        await rows(key).nth(23).waitFor();
        assert.equal(await rows(key).count(), 24);
      }
      for (const key of ['archived', 'done']) {
        const more = panel(key).locator('.archive-shelf-more');
        await more.waitFor();
        // After a pointer tag choice, Return still belongs to the focused
        // button even when keyboard navigation has not painted its ring.
        if (tagged) await more.focus();
        else {
          await rows(key).nth(23).focus();
          await page.keyboard.press('ArrowDown');
        }
        await more.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Enter');
        await rows(key).nth(24).and(page.locator(':focus')).waitFor();
        assert.deepEqual((await rows(key).evaluateAll(list => list.map(node => node.dataset.id))).sort(), [...ids[key]].sort());
        assert.equal(await more.isVisible(), false);
      }
      assert.deepEqual(reads.slice(start).map(r => [r.view, r.fold, Boolean(r.cursor)]),
        ['done', 'archived', 'archived', 'done'].map((key, i) => [tagged ? 'dossier_archive_by_tag' : 'dossier_archive', key, i >= 2]));
      for (const key of ['done', 'archived']) await toggle(key).click();
    }
  } catch (error) {
    report.pageFailure = await page.evaluate(() => ({
      events: window.pagingEvents, focus: document.activeElement.outerHTML.slice(0, 480),
      folds: [...document.querySelectorAll('.archive-panel')].map(panel => ({
        key: panel.dataset.fold, hidden: panel.hidden, rows: panel.querySelectorAll('.shelf-dossier').length,
        more: panel.querySelector('.archive-shelf-more').outerHTML, status: panel.querySelector('.archive-shelf-notice').textContent,
      })),
    }));
    throw error;
  } finally { await context.close(); }
}

async function checkTagChanges(origin, actor) {
  const topic_id = 'survey-changes', name = 'Fieldwork';
  const send = request => control({ operation_id: 'survey-' + ++operation, sender: actor, topic_id, ...request }).then(committed);
  const post = body => send({ method: 'agent_message', source: 'topic', read: true, body, divergence_reason: 'Separate field note.' });
  const tag = (message_id, applied) => send({ method: 'stack_act', message_id, kind: 'stack.tag', args: { name, applied } });
  const open = await post('Keep open'), filed = await post('Mark done from the shelf');
  const messages = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id, direction: 'before', limit: 10 } });
  const id = filed.message_id;
  await send({ method: 'stack_act', kind: 'stack.aside', message_id: id,
    args: { through: messages.items.find(row => row.id === id).seq } });
  await tag(open.message_id, true);
  await tag(id, true);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  try {
    await page.goto(origin + '/?topic=' + topic_id);
    const shelf = page.locator('#archive-shelf'), done = shelf.locator('.shelf-topics-done-toggle');
    const archived = shelf.locator('.shelf-archive-toggle'), row = shelf.locator('.shelf-dossier[data-id="' + id + '"]');
    await page.locator('.tag-switch[data-tag-key=fieldwork]').click();
    await page.locator('.rail-tag-bar').getByText('2 here', { exact: true }).waitFor();
    await page.locator('#things [data-open-dossier="' + open.message_id + '"]').waitFor();
    await archived.click();
    await row.press('Shift+F10');
    await page.getByRole('menuitem', { name: /^Mark done/ }).click();
    await done.locator('.ol-footer-count').filter({ hasText: /^1$/ }).waitFor();
    await archived.waitFor({ state: 'hidden' });
    await done.click();
    await row.and(page.locator('#done-panel .shelf-dossier')).waitFor();
    await page.locator('.kept-dossier-toast:visible').getByRole('button', { name: /Undo/ }).press('Enter');
    await row.and(page.locator('#archive-panel .shelf-dossier')).waitFor();
    await done.waitFor({ state: 'hidden' });
    await row.and(page.locator(':focus')).waitFor();
    assert.equal(await archived.locator('.ol-footer-count').textContent(), '1');
    await tag(id, false);
    await page.locator('.rail-tag-bar').getByText('1 here', { exact: true }).waitFor();
    await shelf.waitFor({ state: 'hidden' });
    assert.equal(await shelf.count(), 1);
    assert.equal(await page.locator('.tag-switch[data-tag-key=fieldwork]').isVisible(), true);
    assert.deepEqual(errors, []);
    report.tagChanges = ['mark done', 'undo', 'untag last archived'];
  } finally { await context.close(); }
}

try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  outlineKey = 'aim-next.outline-open.' + JSON.stringify([instance_id, actor]);
  const changesOnly = process.argv.includes('--changes-only');
  const sizes = changesOnly || process.argv.includes('--pages-only') ? [] : quick ? [1] : [1, 24];
  for (const receipt of await control({ method: 'navigation_topics', topics: [
    { id: 'survey-changes', title: 'Survey updates' }, { id: 'survey-26', title: 'Survey paging' },
    ...sizes.map(count => ({ id: 'survey-' + count, title: 'Survey ' + count })),
    { id: 'completed', title: 'Completed' }, { id: 'filed', title: 'Filed' },
  ] })) committed(receipt);
  for (const [topic_id, args] of [['completed', { state: 'done' }], ['filed', { archived: true }]])
    committed(await control({ method: 'topic_state', operation_id: 'state-' + topic_id, topic_id, args }));
  browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.browserVersion = browser.version();
  for (const size of sizes) {
    const seeded = await seed(actor, size);
    for (const width of quick ? [1440] : [1440, 390]) for (const look of quick ? ['black'] : ['black', 'paper']) {
      await check(origin, seeded, width, look);
      console.log(engine, size, width, look, 'passed');
    }
  }
  if (!before && !quick && !changesOnly) await checkPages(origin, await seed(actor, 26));
  if (!before && !quick) await checkTagChanges(origin, actor);
} finally {
  await browser?.close();
  fixture.kill();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
