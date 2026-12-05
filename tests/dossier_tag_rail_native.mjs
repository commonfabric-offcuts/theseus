import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', mode = 'folds'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
assert.ok(['folds', 'switches'].includes(mode));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, mode, cases: [] };
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'garden-tags';
  await control({ method: 'light_outcome', outcome: 'garden', title: 'Garden notes',
    topic: { id: topic, title: 'Spring planting' } });
  let operation = 0;
  const command = async words => {
    const receipt = await control({ operation_id: 'tag-rail-' + ++operation, sender: actor, topic_id: topic, ...words });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async body => (await command({ method: 'agent_message', source: 'topic', body,
    divergence_reason: 'Independent synthetic garden dossier.', read: true })).message_id;
  const act = (kind, message_id, args) => command({ method: 'stack_act', kind, message_id, args });
  const tags = (id, name) => act('stack.tag', id, { name, applied: true });
  const roots = [];
  for (let i = 1; i <= 26; i++) roots.push(await post('Planting notes ' + String(i).padStart(2, '0')));
  const archived = roots.at(-1), trashed = await post('Old potting notes');
  const unrelated = await post('Weather and rain');
  for (let i = 1; i <= 25; i++) await tags(roots[i % roots.length], 'Seed batch ' + String(i).padStart(2, '0'));
  for (const [index, name] of [mode === 'switches' ? 'More' : 'Mulch', 'Herbs', 'Early planting', 'Weekend', 'Seed orders'].entries())
    await tags(roots[index], name);
  for (const id of [...roots, trashed]) await tags(id, 'Garden');
  const withCover = roots.at(-2);
  const coverReply = await command({ method: 'agent_message', sender: agent, reply_to: withCover,
    body: 'Trial beds to compare.', reply_without_quote: 'Synthetic plant trial.', read: true });
  await command({ method: 'stack_act', sender: agent, kind: 'stack.birth', message_id: withCover,
    args: { reply_id: coverReply.message_id, nature: 'Research', done_when: 'Compare two trial beds.' } });
  const recent = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: topic, direction: 'before', limit: 30 } });
  await act('stack.aside', archived, { through: recent.items.find(item => item.id === archived).seq });
  await act('message.star', roots.at(-2), { starred: true });
  await act('stack.trash', trashed, { trashed: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  let refreshDossier = 10;
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const label = width + '-' + colorScheme, phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const requests = [];
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const read = request.postDataJSON();
        if (['dossier_archive', 'dossier_topic_tags', 'dossier_tagged'].includes(read?.name) ||
            read?.name === 'topic_messages' && read.args.dossier_id) requests.push(read);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#things-open').tap();
      const rail = page.locator('#things');
      const shelf = rail.locator('.archive-shelf');
      const tagsPanel = rail.locator(':scope > .tag-shelf');
      const activate = target => phone ? target.tap() : target.click();
      if (mode === 'switches') {
        // This runs only in a test checkout with the dormant switch enabled.
        const switches = tagsPanel.locator('.tag-switch');
        const selected = tagsPanel.locator('.tag-switch[aria-pressed=true]');
        const bar = rail.locator('.rail-tag-bar');
        const clear = bar.locator('[aria-label="Clear tag"]');
        await switches.first().waitFor();
        assert.equal(await switches.count(), 6);
        assert.equal(await bar.isHidden(), true);
        assert.equal(requests.filter(read => read.name !== 'dossier_archive').length, 0);
        const first = switches.first(), second = switches.nth(1);
        await activate(first);
        await bar.waitFor();
        const count = await first.locator('.tag-switch-count').textContent();
        assert.equal(await bar.locator('.rail-tag-count').textContent(), count + ' here');
        assert.equal(await first.getAttribute('aria-pressed'), 'true');
        if (!phone) {
          const dossier = rail.locator('button[data-open-dossier][role=treeitem]').first();
          const selectedDossiers = rail.locator('button[data-open-dossier][aria-selected=true]');
          const menu = page.locator('.message-menu-list[role=menu]');
          const openSelectionMenu = async () => {
            await dossier.focus();
            await page.keyboard.press('Shift+ArrowDown');
            await selectedDossiers.nth(1).waitFor();
            await dossier.press('Shift+F10');
            await menu.waitFor();
          };
          await openSelectionMenu();
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          assert.equal(await dossier.getAttribute('aria-selected'), 'true');
          await page.keyboard.press('Escape');
          assert.equal(await rail.getAttribute('aria-multiselectable'), null);
          assert.equal(await first.getAttribute('aria-pressed'), 'true');
          await openSelectionMenu();
        }
        await activate(second);
        assert.equal(await rail.getAttribute('aria-multiselectable'), null);
        assert.equal(await page.locator('.message-menu-list[role=menu]').isHidden(), true);
        assert.equal(await first.getAttribute('aria-pressed'), 'false');
        assert.equal(await second.getAttribute('aria-pressed'), 'true');
        await activate(second);
        await bar.waitFor({ state: 'hidden' });
        const more = tagsPanel.locator('.tag-switch-more[role=treeitem]');
        const moreTag = tagsPanel.locator('.tag-switch[data-tag-key="more"]');
        const moreTagCount = moreTag.locator('.tag-switch-count');
        const nextCount = Number(await moreTagCount.textContent()) + 1;
        await more.focus();
        await tags(roots[refreshDossier++], 'More');
        await moreTagCount.filter({ hasText: new RegExp('^' + nextCount + '$') }).waitFor();
        assert.equal(await more.evaluate(el => el.ownerDocument.activeElement === el), true,
          'the pagination button keeps focus when the tag named More repaints');
        await page.keyboard.press('Enter');
        await switches.nth(6).waitFor();
        assert.equal(await moreTag.getAttribute('aria-pressed'), 'false');
        assert.equal(requests.filter(read => read.name === 'dossier_topic_tags').length, 1);
        await activate(switches.nth(6));
        assert.equal(await selected.count(), 1);
        assert.equal(await switches.nth(6).getAttribute('aria-pressed'), 'true');
        const picked = await selected.locator('.tag-switch-name').textContent();
        const name = bar.locator('.rail-tag-name');
        assert.equal(await name.textContent(), picked);
        assert.equal(await name.evaluate(el => el.scrollWidth <= el.clientWidth), true);
        const status = rail.locator('.rail-top-controls > [role=status]');
        const spoken = `Tagged “${picked}”, 1 here`;
        assert.equal(await status.textContent(), spoken);
        assert.ok((await status.ariaSnapshot()).includes(spoken));
        await page.screenshot({ path: join(output, label + '-tag-switches.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await bar.waitFor({ state: 'hidden' });
        assert.equal(await selected.count(), 0);
        if (phone) {
          assert.equal(await page.locator('html').getAttribute('data-things-open'), '');
          await page.keyboard.press('Escape');
          await rail.waitFor({ state: 'hidden' });
          await page.locator('#things-open').tap();
        }
        await activate(first);
        await activate(clear);
        await bar.waitFor({ state: 'hidden' });
        await activate(first);
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await page.locator('#things-open').tap();
        await switches.first().waitFor();
        assert.equal(await selected.count(), 0);
        assert.equal(await bar.isHidden(), true);
        assert.deepEqual(errors, []);
        report.cases.push({ label, switches: 6, moreRetainsFocus: true, resetOnReload: true });
        console.log('PASS', label);
        continue;
      }
      const folds = tagsPanel.locator(':scope > .tag-folds');
      const garden = folds.locator(':scope > details[data-tag-fold="name:garden"]');
      const gardenSummary = folds.getByText('Garden', { exact: true }).locator('..');
      const moreTags = folds.locator(':scope > details[data-tag-fold=more]');
      const moreSummary = moreTags.locator(':scope > summary');
      await gardenSummary.waitFor();
      assert.equal(await tagsPanel.locator('.tag-switches').count(), 0);
      assert.equal(await page.locator('#things .rail-tag-bar').isHidden(), true);
      assert.equal(await tagsPanel.getByRole('heading', { name: 'Tags', exact: true }).count(), 1);
      assert.equal(await tagsPanel.locator('.tag-shelf-count').textContent(), '31');
      assert.ok(await tagsPanel.evaluate(panel => panel.nextElementSibling.classList.contains('archive-shelf') &&
        panel.getBoundingClientRect().top < panel.nextElementSibling.getBoundingClientRect().top));
      assert.equal(await shelf.locator('.tag-folds').count(), 0);
      assert.equal(await folds.locator(':scope > details').count(), 7);
      assert.equal(await folds.locator(':scope > details > summary > svg[data-glyph=tag][width="13"]').count(), 7);
      assert.equal(await gardenSummary.locator('.tag-fold-count').textContent(), '26');
      assert.equal(requests.filter(req => req.name !== 'dossier_archive').length, 0, 'closed folds make no page requests');
      assert.ok(requests.some(req => req.name === 'dossier_archive'), 'heads ride the Archived read');

      await gardenSummary.and(folds.locator('[role=treeitem]')).waitFor();
      await gardenSummary.focus();
      await page.keyboard.press('ArrowDown');
      const step = await gardenSummary.evaluate(el => ({
        expected: el.parentElement.nextElementSibling?.firstElementChild.textContent,
        focused: document.activeElement.textContent,
        matches: el.parentElement.nextElementSibling?.firstElementChild === document.activeElement,
      }));
      assert.equal(step.matches, true, JSON.stringify(step));
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowRight');
      const gardenRows = garden.locator('.tag-dossier');
      // The key tree names interactive rows treeitems after their first draw.
      await garden.getByText('Show 2 more', { exact: true }).waitFor();
      assert.equal(await gardenRows.count(), 24);
      assert.equal(await gardenRows.first().locator('.open-dossier-title').textContent(), 'Planting notes 26');
      assert.equal(await gardenRows.first().locator('.open-dossier-detail').textContent(), 'Archived');
      assert.equal(await gardenRows.nth(1).locator('.open-dossier-mark').textContent(), '★');
      assert.equal(await gardenRows.nth(1).locator('.open-dossier-detail').textContent(), 'Research · Open');
      const firstGardenRead = requests.filter(req => req.name === 'dossier_tagged');
      assert.equal(firstGardenRead.length, 1);
      assert.equal(firstGardenRead[0].args.name, 'Garden');
      await page.keyboard.press('ArrowRight');
      assert.equal(await gardenRows.first().evaluate(el => el === document.activeElement), true);
      const first = gardenRows.first();
      const menu = page.getByRole('menu', { name: 'This message' });
      await first.scrollIntoViewIfNeeded();
      assert.equal(requests.filter(req => req.args.dossier_id === archived).length, 0);
      let gesture;
      if (phone && colorScheme === 'light' && engine === 'chromium') {
        gesture = 'touch hold';
        const cdp = await context.newCDPSession(page);
        const { x, y, width, height } = await first.boundingBox();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
        await new Promise(resolve => setTimeout(resolve, 650));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else if (!phone && colorScheme === 'light') {
        gesture = 'right-click';
        await first.click({ button: 'right' });
      } else {
        gesture = phone ? 'ContextMenu' : 'Shift+F10';
        await first.focus();
        await page.keyboard.press(gesture);
      }
      await menu.waitFor();
      assert.equal(requests.filter(req => req.args.dossier_id === archived).length, 1);
      const bringBack = menu.locator('[data-menu-key=aside]');
      await bringBack.waitFor();
      assert.match(await bringBack.getAttribute('aria-label'), /^Bring back/);
      await menu.getByRole('menuitem', { name: 'Move to Trash', exact: true }).waitFor();
      await page.screenshot({ path: join(output, label + '-menu.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      await first.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-rows.png'), animations: 'disabled' });
      const gardenNext = garden.getByText('Show 2 more', { exact: true });
      await gardenNext.focus();
      await page.keyboard.press('Enter');
      await gardenRows.nth(25).waitFor();
      assert.equal(await gardenRows.count(), 26);
      assert.equal(await gardenRows.last().locator('.open-dossier-title').textContent(), 'Planting notes 01');
      assert.equal(await gardenRows.nth(24).evaluate(el => el === document.activeElement), true);
      assert.equal(await garden.locator(':scope > .tag-fold-more').isHidden(), true);
      const gardenReads = requests.filter(req => req.name === 'dossier_tagged');
      assert.equal(gardenReads.length, 2);
      assert.ok(Number.isSafeInteger(gardenReads[1].args.cursor));
      if (label === '1280-light') {
        const held = await gardenRows.nth(24).elementHandle();
        const secondPage = page.waitForResponse(response => {
          const request = response.request();
          if (new URL(request.url()).pathname !== '/api/view' || request.method() !== 'POST') return false;
          const read = request.postDataJSON();
          return read?.name === 'dossier_tagged' && read.args.name === 'Garden' && Number.isSafeInteger(read.args.cursor);
        });
        await command({ method: 'agent_edit', message_id: unrelated, body: 'Weather and the first rain' });
        await (await secondPage).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await gardenRows.count(), 26, 'a background edit preserves the loaded page depth');
        assert.equal(await held.evaluate(el => el === document.activeElement && el.isConnected), true,
          'a background edit preserves the page-two element and its focus');
        report.refreshKeptPageTwo = true;

        const seedSummary = folds.getByText('Seed orders', { exact: true }).locator('..');
        const seed = seedSummary.locator('..');
        await seedSummary.click();
        await seed.locator('.tag-dossier').waitFor();
        await gardenSummary.evaluate(el => el.scrollIntoView({ block: 'center' }));
        assert.ok(await seed.evaluate(el => el.getBoundingClientRect().top >= innerHeight));
        const seedReads = () => requests.filter(req => req.name === 'dossier_tagged' && req.args.name === 'Seed orders').length;
        const beforeEdit = seedReads();
        const reread = page.waitForResponse(response => {
          const request = response.request();
          return new URL(request.url()).pathname === '/api/view' && request.method() === 'POST' &&
            request.postDataJSON()?.name === 'dossier_archive';
        });
        await command({ method: 'agent_edit', message_id: unrelated, revision: 2, body: 'Weather after the rain' });
        await (await reread).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(seedReads(), beforeEdit, 'an open fold below the viewport makes no request');
        const deferred = page.waitForResponse(response => {
          const request = response.request();
          if (new URL(request.url()).pathname !== '/api/view' || request.method() !== 'POST') return false;
          const read = request.postDataJSON();
          return read?.name === 'dossier_tagged' && read.args.name === 'Seed orders';
        });
        await seedSummary.scrollIntoViewIfNeeded();
        await (await deferred).finished();
        await seedSummary.click();
        await held.focus();
        report.offscreenRefreshDeferred = true;
      }
      if (label === '390-dark') {
        await gardenRows.last().focus();
        await act('stack.tag', roots[0], { name: 'Garden', applied: false });
        await page.waitForFunction(id => {
          const rows = [...document.querySelectorAll('details[data-tag-fold="name:garden"] .tag-dossier')];
          return rows.length === 25 && rows.at(-1)?.dataset.tagDossier === id && rows.at(-1) === document.activeElement;
        }, roots[1]);
        report.refreshFocusedNeighbor = true;
      }
      await page.keyboard.press('ArrowLeft');
      assert.equal(await gardenSummary.evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await garden.getAttribute('open'), null);

      const dossierReads = requests.filter(req => req.name === 'dossier_tagged').length;
      await moreSummary.focus();
      await page.keyboard.press('Enter');
      await moreTags.getByText('Show 1 more', { exact: true }).waitFor();
      assert.equal(await moreTags.locator('.tag-fold-rows > details').count(), 24);
      const nameReads = () => requests.filter(req => req.name === 'dossier_topic_tags');
      assert.equal(nameReads().length, 1);
      await activate(moreTags.getByText('Show 1 more', { exact: true }));
      await moreTags.getByText('Seed batch 01', { exact: true }).waitFor();
      assert.equal(await moreTags.locator('.tag-fold-rows > details').count(), 25);
      assert.equal(nameReads().length, 2);
      assert.equal(requests.filter(req => req.name === 'dossier_tagged').length, dossierReads, 'closed nested folds make no requests');
      await moreSummary.focus();
      await page.keyboard.press('ArrowLeft');
      const seedOrders = folds.getByText('Seed orders', { exact: true }).locator('..');
      await activate(seedOrders);
      await seedOrders.locator('..').locator('.tag-dossier').waitFor();
      assert.ok(await seedOrders.evaluate(summary => {
        const name = summary.querySelector('.tag-fold-title'), row = summary.parentElement.querySelector('.tag-dossier');
        const style = getComputedStyle(row);
        return row.getBoundingClientRect().left + parseFloat(style.paddingLeft) > name.getBoundingClientRect().left &&
          [summary, row].every(node => getComputedStyle(node).webkitTapHighlightColor === 'rgba(0, 0, 0, 0)');
      }));
      await shelf.locator('.archive-trash > summary').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-tag-folds.png'), animations: 'disabled' });

      await activate(gardenSummary);
      if (label === '1280-light') {
        const row = garden.locator(`a[data-tag-dossier="${withCover}"]`);
        const count = row.locator('.open-dossier-unread');
        const card = page.locator(`#messages .message-card[data-id="${coverReply.message_id}"]`);
        const menu = page.getByRole('menu', { name: 'This message' });
        await row.scrollIntoViewIfNeeded();
        assert.equal(await count.textContent(), '');
        await card.click({ button: 'right' });
        await menu.getByRole('menuitemcheckbox', { name: 'Mark unread', exact: true }).click();
        await count.filter({ hasText: /^1$/ }).waitFor();
        await page.screenshot({ path: join(output, label + '-mark-unread.png'), animations: 'disabled' });
        await card.click({ button: 'right' });
        await menu.getByRole('menuitemcheckbox', { name: 'Mark read', exact: true }).click();
        await count.filter({ hasText: /^$/ }).waitFor({ state: 'attached' });
        report.markUnreadAndRead = true;
      }
      if (label === '390-dark') {
        const id = roots[2];
        const row = garden.locator(`a[data-tag-dossier="${id}"]`);
        await row.scrollIntoViewIfNeeded();
        const reply = await command({ method: 'agent_message', sender: agent, join: true,
          reply_to: id, body: 'The seeds arrived.', addressees: [actor], reply_without_quote: 'Synthetic planting update.' });
        const count = row.locator('.open-dossier-unread');
        await count.filter({ hasText: /^1$/ }).waitFor();
        assert.equal(await garden.locator(':scope > .archive-shelf-notice').textContent(), '');
        const pageData = await control({ method: 'agent_view', name: 'topic_messages', actor,
          args: { topic_id: topic, message_ids: [reply.message_id] } });
        await act('stack.aside', id, { through: pageData.items[0].seq, clear_new: true });
        await row.locator('.open-dossier-detail').filter({ hasText: /^Archived$/ }).waitFor();
        assert.equal(await count.textContent(), '');
        await act('stack.trash', id, { trashed: true });
        await row.waitFor({ state: 'detached' });
        report.replyArchiveTrash = true;
      }
      const target = gardenRows.first();
      await target.waitFor();
      assert.equal(await target.locator('.open-dossier-title').textContent(), 'Planting notes 26');
      if (phone) await target.tap();
      else { await target.focus(); await page.keyboard.press('Enter'); }
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, archived);
      if (phone) assert.equal(await page.locator('html').getAttribute('data-things-open'), null);
      const stillArchived = await control({ method: 'agent_view', actor, name: 'dossier_archive', args: { topic_id: topic } });
      assert.ok(stillArchived.items.some(item => item.message_id === archived));
      assert.deepEqual(errors, []);
      report.cases.push({ label, gesture, totalTags: 31, heads: 6, dossierPages: [24, 2], moreTagPages: [24, 1], openedInFeed: archived });
      console.log('PASS', label);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
