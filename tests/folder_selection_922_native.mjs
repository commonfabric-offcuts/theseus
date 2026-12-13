import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', output + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = reply => {
  assert.equal(reply.status, 'committed', JSON.stringify(reply));
  return reply.result;
};
const ids = ['phone-922-c', 'phone-922-b', 'phone-922-a'];
const report = { desktop: [], phone: [], faults: [] };
let serial = 0, browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  for (const receipt of await control({ method: 'navigation_topics', topics: [
    ...[...ids].reverse().map((id, index) => ({ id, title: 'Selected topic ' + (index + 1) })),
    { id: 'phone-922-unavailable', title: 'Folder placements unavailable' },
    { id: 'phone-922-truncated', title: 'Several aliases' },
  ] })) committed(receipt);
  const makeFolder = (name, topic_ids = []) => control({ method: 'folder', kind: 'folder.create',
    args: { name, topic_ids }, target: { workspace_id: 'w1' }, operation_id: 'folders-922-seed-' + ++serial }).then(committed);
  const { folder: dest } = await makeFolder('Destination');
  const view = (name, args) => control({ method: 'agent_view', actor, name, args: { workspace_id: 'w1', ...args } });
  const state = async () => (await view('workspace_topics', { limit: 20 })).items
    .filter(item => ids.includes(item.id)).map(({ id, home, aliases }) => ({ id, home, aliases }));
  const original = await state();
  assert.equal(original.length, 3);

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const phone of [false, true]) {
    const steps = phone ? report.phone : report.desktop;
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 820 },
      isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
    let page;
    try {
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => report.faults.push(error.stack));
      const folderReads = [], writes = [], operationReads = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/view')) {
          const { name, args } = request.postDataJSON();
          if (name === 'operation') operationReads.push(args.operation_id);
          if (name === 'workspace_topics' && args.scope === 'root' && args.limit === 1) folderReads.push(args);
        } else if (request.url().endsWith('/api/command')) {
          const { kind, args, operation_id } = request.postDataJSON();
          if (kind.startsWith('folder.')) writes.push({ kind, args, operation_id });
        }
      });
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name !== 'workspace_topics' || request.args.workspace_id !== 'w1' || request.args.scope !== 'root' ||
            request.args.limit === 1 || request.args.folder_id || request.args.build || request.args.cursor) return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        body.items = (body.items ?? []).filter(item => item.id !== 'phone-922-unavailable');
        for (const item of body.items ?? []) {
          if (item.id === 'phone-922-truncated') {
            item.aliases = [dest.id];
            item.aliases_truncated = true;
          }
        }
        await route.fulfill({ response, json: body });
      });

      const url = origin + '/?workspace=w1';
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      const cards = page.locator('.outcome-topic-cards');
      const card = id => cards.locator('a[data-topic-id="' + id + '"]');
      const bar = page.locator('#topic-navigation').getByRole('group', { name: 'Topic selection' });
      const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
      const count = async total => {
        await bar.getByRole('status').filter({ hasText: new RegExp('^' + total + ' selected$') }).waitFor();
        assert.equal(await cards.locator('[data-folder-selected]').count(), total);
      };
      const lastCardAboveBar = async () => {
        const lastCard = cards.locator('a.outcome-topic-card').last();
        await page.waitForFunction(() => {
          const cards = document.querySelector('.outcome-topic-cards');
          const bar = document.querySelector('#topic-navigation > .ol-selection-bar');
          return Math.abs(parseFloat(getComputedStyle(cards).paddingBottom) - bar.getBoundingClientRect().height) < 1;
        });
        await lastCard.evaluate(node => node.scrollIntoView({ block: 'end' }));
        const [lastBox, barBox] = await Promise.all([lastCard.boundingBox(), bar.boundingBox()]);
        assert(lastBox.y + lastBox.height <= barBox.y + 1, JSON.stringify({ lastBox, barBox }));
      };
      const pick = async (mode, label = dest.id) => {
        const action = mode === 'Move' ? 'Move to' : 'Alias in';
        await bar.getByRole('button', { name: action + '…' }).click();
        const dialog = page.getByRole('dialog', { name: action });
        await dialog.locator('select').selectOption(label);
        await dialog.getByRole('button', { name: mode, exact: true }).click();
      };
      const restore = async () => {
        const stored = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON().kind === 'folder.place_undo');
        await undo.click();
        committed(await (await stored).json());
        await undo.waitFor({ state: 'hidden' });
        assert.deepEqual(await state(), original);
      };

      if (phone) {
        const client = await context.newCDPSession(page);
        const hold = async (id, cancel = false) => {
          const row = card(id);
          await row.scrollIntoViewIfNeeded();
          const box = await row.boundingBox();
          const x = box.x + box.width / 2, y = box.y + box.height / 2;
          await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          if (cancel) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 60 }] });
          await pause(620);
          await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await hold(ids[0], true);
        assert.equal(page.url(), url);
        assert.equal(await bar.isVisible(), false);
        await hold(ids[0]);
        await count(1);
        assert.equal(page.url(), url);
        await card(ids[1]).tap();
        await count(2);
        assert.equal(await card(ids[0]).getAttribute('draggable'), 'false');
        const styles = await cards.locator('[data-folder-selected]').evaluateAll(rows => rows.map(row => {
          const style = getComputedStyle(row);
          return [style.backgroundColor, style.webkitTapHighlightColor];
        }));
        assert.deepEqual(styles, Array(2).fill(['rgb(22, 75, 72)', 'rgba(0, 0, 0, 0)']));
        await lastCardAboveBar();
        await page.screenshot({ path: output + '/phone-selection.png' });
        let firstAlias, heardAlias, dropAlias;
        const requested = new Promise(resolve => { heardAlias = resolve; });
        const held = new Promise(resolve => { dropAlias = resolve; });
        const loseAlias = async route => {
          const command = route.request().postDataJSON();
          if (command.kind !== 'folder.place' || command.args.mode !== 'alias' || firstAlias) return route.fallback();
          firstAlias = command.operation_id;
          heardAlias();
          await held;
          await route.abort('failed').catch(() => {});
        };
        await page.route('**/api/command', loseAlias);
        try {
          await pick('Alias');
          await requested;
          const reopening = page.waitForResponse(response => {
            if (!response.url().endsWith('/api/view')) return false;
            const { name, args } = response.request().postDataJSON();
            return name === 'operation' && args.operation_id === firstAlias;
          });
          await page.reload();
          dropAlias();
          const retry = bar.getByRole('button', { name: 'Check again' });
          await retry.waitFor();
          assert.equal(await page.locator('#rail.open').isVisible(), false, 'the outcome page owns recovery with the drawer closed');
          const receipt = await (await reopening).json();
          assert.equal(receipt.status, 'unknown');
          assert.equal(writes.filter(write => write.kind === 'folder.place').length, 1, 'reload sent no placement command');
          assert.deepEqual(await state(), original);
          const words = bar.getByText("Alias in “Destination” didn't confirm. Check again sends the same change, so nothing happens twice.");
          await words.waitFor();
          const [noticeBox, retryBox, barBox] = await Promise.all([words.boundingBox(), retry.boundingBox(), bar.boundingBox()]);
          assert(retryBox.y >= noticeBox.y + noticeBox.height && retryBox.height >= 44, JSON.stringify({ noticeBox, retryBox }));
          assert(retryBox.x > noticeBox.x && retryBox.x + retryBox.width <= barBox.x + barBox.width);
          assert.equal(await retry.evaluate(button => getComputedStyle(button).borderStyle), 'solid');
          await page.screenshot({ path: output + '/phone-recovery.png' });
          await retry.tap();
          await undo.waitFor();
          const attempts = writes.filter(write => write.kind === 'folder.place').map(write => write.operation_id);
          assert.deepEqual(attempts, [firstAlias, firstAlias], 'Check again retries the original ID');
        } finally {
          dropAlias();
          await page.unroute('**/api/command', loseAlias);
        }
        const selected = new Set(ids.slice(0, 2));
        assert.deepEqual(await state(), original.map(item => ({ ...item, aliases: selected.has(item.id) ? [dest.id] : [] })));
        await restore();
        await hold(ids[0]);
        await bar.getByRole('button', { name: 'New folder' }).tap();
        const name = bar.getByRole('textbox', { name: 'Folder name' });
        await name.waitFor();
        await name.fill('Created on phone');
        await name.press('Enter');
        await name.waitFor({ state: 'hidden' });
        await restore();
        steps.push('touch scroll cancelled hold', 'hold and tap selected two', 'unrecorded Alias retried from the outcome home with the same ID', 'alias and create with Undo');
      } else {
        const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
        await card(ids[0]).click({ modifiers: [modifier] });
        await count(1);
        await card(ids[2]).click({ modifiers: ['Shift'] });
        await count(3);
        await page.keyboard.press('Escape');
        await bar.waitFor({ state: 'hidden' });
        assert.equal(await card('phone-922-unavailable').count(), 0);
        assert.equal(await bar.isVisible(), false);
        const truncated = card('phone-922-truncated');
        assert.equal(await truncated.getAttribute('title'), 'Also in more folders than shown');
        assert.equal(await truncated.and(page.getByRole('link', { name: /Also in more folders than shown/ })).count(), 1);
        await card(ids[0]).click({ modifiers: [modifier] });
        await card(ids[1]).click();
        await bar.waitFor({ state: 'hidden' });
        assert.equal(page.url(), url);
        await card(ids[0]).click({ modifiers: [modifier] });
        await card(ids[2]).click({ modifiers: ['Shift'] });
        await count(3);
        await lastCardAboveBar();
        await page.screenshot({ path: output + '/desktop-selection.png' });
        await pick('Move');
        await undo.waitFor();
        assert.deepEqual(await state(), original.map(item => ({ ...item, home: dest.id })));
        for (const id of ids) await card(id).waitFor({ state: 'hidden' });
        await restore();
        for (const id of ids) await card(id).waitFor();
        let releaseAlias, receiveAlias;
        const held = new Promise(resolve => { releaseAlias = resolve; });
        const aliasSaved = new Promise(resolve => { receiveAlias = resolve; });
        const holdAlias = async route => {
          const { kind, args } = route.request().postDataJSON();
          if (kind !== 'folder.place' || args.mode !== 'alias') return route.fallback();
          const answer = await route.fetch();
          receiveAlias(await answer.json());
          await held;
          await route.abort('failed').catch(() => {});
        };
        await page.route('**/api/command', holdAlias);
        try {
          await card(ids[0]).click({ modifiers: [modifier] });
          await pick('Alias');
          const answer = await aliasSaved;
          committed(answer);
          await card(ids[1]).click();
          await page.waitForURL(target => target.searchParams.get('topic') === ids[1]);
          await page.locator('body[data-ready=true]').waitFor();
          releaseAlias();
          await undo.waitFor();
          assert(operationReads.includes(answer.operation_id), 'the new document reads the original receipt');
        } finally {
          releaseAlias();
          await page.unroute('**/api/command', holdAlias);
        }
        await page.reload();
        await undo.waitFor();
        await restore();
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await undo.count(), 0);
        steps.push('toggle, range, Escape, and plain click', 'unavailable and truncated placements',
          'move leaves the outcome root and Undo restores it', 'lost Alias receipt and Undo survived navigation and reload');
      }
      assert.equal(folderReads.length, phone ? 1 : 2, 'each picker reads one bounded folder tree');
      assert.equal(writes.filter(write => write.kind === 'folder.place').length, 2);
      assert.equal(writes.filter(write => write.kind === 'folder.place_undo').length, 2);
    } finally {
      await page?.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  }
  assert.deepEqual(report.faults, []);
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(output + '/result.json', JSON.stringify({ ...report, fixtureErrors: errors() }, null, 2));
}
