import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = process.env.AIM_ENGINE ?? 'chromium'] = process.argv.slice(2);
assert.ok(out);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser, operation = 0;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = [1440, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
    ['light', 'dark'].map(colorScheme => ({ width, look, colorScheme }))));
  for (const [index, cell] of cells.entries()) {
    if (process.env.AIM_NOTICE_CELL && process.env.AIM_NOTICE_CELL !== String(index + 1)) continue;
    const { width, look, colorScheme } = cell;
    results.push(cell);
    const key = `notices-${width}-${look}-${colorScheme}`, phone = width === 390;
    const [{ result: { message_id: opening } }] = await control({ method: 'navigation_topics',
      topics: [{ id: key, title: 'Dock notices', participants: [agent] }] });
    async function post(body, parent) {
      const reply = parent ? { reply_to: parent, reply_without_quote: 'Checking notice promotion.' }
        : { divergence_reason: 'An independent fixture notice.' };
      const receipt = await control({ method: 'agent_message', operation_id: `notice-${++operation}`, sender: agent,
        source: 'topic', topic_id: key, body, addressees: [actor], ...reply });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    async function dockRows() {
      const rows = [];
      let cursor;
      do {
        const result = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
          args: { topic_id: key, limit: 40, include_notices: true, ...(cursor && { cursor }) } });
        assert.ok(Array.isArray(result.items), JSON.stringify(result));
        rows.push(...result.items);
        cursor = result.next_cursor;
      } while (cursor);
      return rows;
    }

    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    cell.errors = [];
    page.on('pageerror', error => cell.errors.push(error.message));
    let followingDockPages = 0;
    page.on('request', request => {
      const view = request.postDataJSON();
      if (view?.name === 'topic_open_dossiers' && view.args?.cursor && !view.args.one_dossier) followingDockPages++;
    });
    const dock = page.locator(phone ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
    const notices = dock.locator('button[data-open-notices]');
    const header = page.locator('#messages .notices-page-heading');
    const cards = page.locator('#messages > [data-notice-card]:visible');
    async function openDock() {
      if (await dock.evaluate(el => el.open)) return;
      if (phone) await page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').tap();
      else await dock.locator('.things-disclosure').click();
    }
    await page.goto(origin + '/?topic=' + key);
    await page.locator('body[data-ready=true]').waitFor();
    await openDock();
    await dock.locator(`[data-open-dossier="${opening}"]`).waitFor();
    assert.equal(await notices.count(), 0);
    const first = await post('Notice 1');
    await dock.locator(`[data-open-dossier="${first}"]`).waitFor();
    assert.equal(await notices.count(), 0);
    let second = await post('Notice 2');
    await notices.getByText('2 posts, no replies').waitFor();
    assert.equal(await dock.locator(`[data-open-dossier="${first}"]`).count(), 0);
    assert.ok(await notices.evaluate(el => el.parentElement === el.parentElement.parentElement.lastElementChild));
    if (index === 0) {
      await notices.click();
      await header.getByRole('heading', { name: 'Notices' }).waitFor();
      await post('The two-notice group drops back to one.', second);
      await header.waitFor({ state: 'detached' });
      await openDock();
      await dock.locator(`[data-open-dossier="${first}"]`).waitFor();
      assert.equal(await notices.count(), 0);
      second = await post('A new second notice');
    }
    const roots = [first, second];
    for (let n = 3; n <= 49; n++) roots.push(await post(`Notice ${n}`));
    await notices.getByText('49 posts, no replies').waitFor();
    assert.equal((await dockRows()).filter(row => row.notice).length, 49);
    assert.equal(followingDockPages, 0, 'The ordinary Dock waits for an explicit request before paging');
    await notices.click();
    await header.getByRole('heading', { name: 'Notices' }).waitFor();
    roots.push(await post('Notice 50 while the grouped page is open'));
    await page.waitForFunction(() => document.querySelectorAll('#messages > [data-notice-card]:not([hidden])').length === 50);
    assert.deepEqual(await cards.evaluateAll(sections => sections.map(node => node.dataset.dossier)), roots.slice().reverse());

    await post('This reply promotes an earlier notice.', second);
    await page.waitForFunction(id => !document.querySelector(`#messages > [data-notice-card][data-dossier="${id}"]`), second);
    await openDock();
    await dock.locator(`[data-open-dossier="${second}"]`).waitFor();
    await notices.getByText('49 posts, no replies').waitFor();
    if (phone) await page.keyboard.press('Escape');
    const [putAway] = await Promise.all([
      page.waitForResponse(response => response.request().postDataJSON()?.args?.act === 'stack.clear_new'),
      header.getByRole('button', { name: 'Put away' }).click(),
    ]);
    assert.equal((await putAway.json()).result.cleared_new.length, 49);
    await header.waitFor({ state: 'detached' });
    assert.ok((await dockRows()).filter(row => row.notice).every(row => row.unread === 0));

    await openDock();
    await dock.locator('button[data-view=one]').click();
    await page.locator('#messages[data-single-dossier-view]').waitFor();
    await openDock();
    await notices.getByText('49 posts, no replies').waitFor();
    const pinned = page.locator('.pinned-dock-button');
    const dockCount = (await dock.locator('button[data-open-dossier]').count()) + 1;
    const pinnedName = `Dossiers, ${dockCount} dossiers`;
    assert.equal(await pinned.getAttribute('aria-label'), pinnedName, 'the pinned Dock name counts the grouped Notices row once');
    assert.equal(await pinned.getAttribute('title'), null, 'the pinned Dock uses its accessible name without a native tooltip');
    for (const [view, name] of [['one', 'One dossier at a time'], ['feed', 'Every dossier in the feed']]) {
      const control = dock.locator(`button[data-view=${view}]`);
      assert.equal(await control.getAttribute('aria-label'), name);
      assert.equal(await control.getAttribute('title'), null);
    }
    await notices.click();
    await header.getByRole('heading', { name: 'Notices' }).waitFor();
    assert.equal(await cards.count(), 49);
    await page.screenshot({ path: join(out, key + '.png') });
    const [archiveResponse] = await Promise.all([
      page.waitForResponse(response => response.request().postDataJSON()?.args?.act === 'stack.aside'),
      header.getByRole('button', { name: 'Archive', exact: true }).click({ timeout: 6000 }),
    ]).catch(async error => {
      cell.status = await page.locator('#app-status').textContent();
      cell.grouped = await cards.count();
      throw error;
    });
    assert.equal((await archiveResponse.json()).result.changes.length, 49);
    const toast = page.locator('.release-toast').filter({ hasText: 'Archived 49 notices' });
    await toast.waitFor();
    assert.equal(await toast.count(), 1);
    const archivedRows = await dockRows();
    assert.equal(archivedRows.filter(row => row.notice).length, 0);
    assert.ok(archivedRows.some(row => row.root_id === second));
    const [undoResponse] = await Promise.all([
      page.waitForResponse(response => response.request().postDataJSON()?.kind === 'stack.batch_undo'),
      toast.getByRole('button', { name: /Undo/ }).click(),
    ]);
    assert.equal((await undoResponse.json()).result.changes.length, 49);
    assert.equal((await dockRows()).filter(row => row.notice).length, 49);
    assert.deepEqual(cell.errors, []);
    cell.checked = { group: 50, promotion: 1, read: 49, archived: 49, undo: 49, pinnedName };
    await openDock();
    await dock.locator('button[data-view=feed]').click();
    await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'detached' });
    await context.close();
  }
} finally {
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
