import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, runs: [] };
const committed = body => {
  assert.equal(body.status, 'committed', JSON.stringify(body));
  return body.result;
};
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const parent = committed(await control({ method: 'folder', kind: 'folder.create', args: { name: 'Projects' },
    target: { workspace_id: 'w1' }, operation_id: '1048-projects' })).folder.id;
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'light',
      ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const run = { width, commands: [], pageErrors: [] };
    report.runs.push(run);
    try {
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => run.pageErrors.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        const { kind, args } = request.postDataJSON();
        if (/^(opening|folder)\./.test(kind)) run.commands.push({ kind, args });
      });
      const rail = page.locator('#outline');
      const outcome = rail.locator('.ol-outcome[data-workspace-id=w1]');
      const outcomeName = outcome.locator(':scope > .ol-row > .ol-name');
      const disclosure = outcome.locator(':scope > .ol-row > .ol-disclosure');
      const box = id => rail.locator(`.ol-folder[data-folder-id="${id}"]`);
      const folder = box(parent);
      const folderName = folder.locator(':scope > .ol-folder-name');
      const topicTitle = folder.locator(':scope > .ol-folder-name + .rail-line input');
      const controls = {
        outcome: ['New folder in Isolated wiring', 'New topic in Isolated wiring'],
        folder: ['New folder inside Projects', 'New topic in Projects'],
      };
      const outcomeMenuOrder = [['New topic', 'topic'], ['New folder', 'folder-plus'], ['Rename…', 'pencil'], ['Dim', 'all']];
      const button = label => rail.locator(`button[aria-label="${label}"]`);
      const activate = locator => phone ? locator.tap() : locator.click();
      const openRail = async () => {
        if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') === 'false') {
          await page.locator('#rail-open').tap();
        }
        await outcomeName.waitFor();
      };
      const shot = name => page.screenshot({ path: out + '/' + width + '-' + name + '.png' });
      const opacity = label => button(label).evaluate(el => getComputedStyle(el).opacity);
      const checkControls = async (labels, expected) => {
        assert.deepEqual(await Promise.all(labels.map(opacity)), [expected, expected]);
        const [plus, pen] = await Promise.all(labels.map(label => button(label).boundingBox()));
        assert(plus.x + plus.width <= pen.x, 'folder plus precedes the pencil without overlap');
        if (phone) assert([plus, pen].every(({ width, height }) => width >= 44 && height >= 44));
        assert.deepEqual(await Promise.all(labels.map(label => button(label).getAttribute('title'))), ['New folder', 'New topic']);
        assert.deepEqual(await Promise.all(labels.map(label => button(label).locator('svg').getAttribute('data-glyph'))), ['folder-plus', 'pencil']);
      };
      const command = async (kind, act) => {
        const result = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON().kind === kind).then(async response => committed(await response.json()));
        const [, receipt] = await Promise.all([act(), result]);
        return receipt;
      };
      const rename = async (receipt, parentId, name, evidence) => {
        assert.equal(receipt.folder.parent_id, parentId);
        const editor = box(receipt.folder.id).getByRole('textbox', { name: 'Folder name' });
        await editor.waitFor();
        assert.deepEqual(await editor.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el === document.activeElement]),
          ['New folder', 0, 'New folder'.length, true]);
        if (evidence) await shot(evidence);
        await editor.fill(name);
        await command('folder.rename', () => editor.press('Enter'));
        await box(receipt.folder.id).getByRole('treeitem', { name, exact: true }).waitFor();
      };
      const publish = async (title, evidence) => {
        const editor = topicTitle;
        await editor.waitFor();
        assert.equal(await editor.getAttribute('aria-label'), 'Title of the new topic in Projects');
        assert(await editor.evaluate(el => el === document.activeElement));
        await editor.fill(title);
        if (evidence) await shot(evidence);
        const result = await command('opening.publish', () => editor.press('Enter'));
        assert.equal(run.commands.findLast(cmd => cmd.kind === 'opening.save').args.folder_id, parent);
        await page.waitForURL(url => url.searchParams.get('topic') === result.topic.id);
        const read = await control({ method: 'agent_view', actor, name: 'workspace_topics',
          args: { workspace_id: 'w1', folder_id: parent, limit: 30 } });
        assert.equal(read.items.find(topic => topic.id === result.topic.id)?.home, parent);
        await page.locator('#topic-title').filter({ hasText: title }).waitFor();
        if (phone) await page.locator('#rail:not(.open)').waitFor({ state: 'attached' });
        await openRail();
        await folder.locator(`:scope > .ol-folder-body .ol-folder-topics a[data-topic-id="${result.topic.id}"][aria-current=page]`).waitFor();
        return result.topic.id;
      };
      const reopenDuringPublish = async nextTitle => {
        const title = nextTitle ? 'Published while a new title was typed' : 'Published while the pencil was reopened';
        const held = Promise.withResolvers(), release = Promise.withResolvers();
        const intercept = async route => {
          if (route.request().postDataJSON().kind !== 'opening.publish') return route.continue();
          try {
            const response = await route.fetch({ timeout: 8000 });
            held.resolve(committed(await response.json()).topic.id);
            await release.promise;
            await route.fulfill({ response });
          } catch (error) {
            held.reject(error);
          }
        };
        await page.route('**/api/command', intercept);
        try {
          const before = new URL(page.url()).search;
          await folderName.hover();
          await activate(button(controls.folder[1]));
          await topicTitle.fill(title);
          await Promise.all([
            page.waitForRequest(request => request.url().endsWith('/api/command') &&
              request.postDataJSON().kind === 'opening.publish'),
            topicTitle.press('Enter'),
          ]);
          const created = await held.promise;
          await activate(button(controls.folder[1]));
          await topicTitle.waitFor({ state: 'detached' });
          await activate(button(controls.folder[1]));
          if (nextTitle) await topicTitle.fill(nextTitle);
          release.resolve();
          await topicTitle.and(page.locator('input:not([aria-busy])')).waitFor();
          assert.equal(await topicTitle.inputValue(), nextTitle);
          assert.equal(new URL(page.url()).search, before, 'a stale publication leaves the reopened editor in place');
          if (!nextTitle) {
            const publishes = run.commands.filter(cmd => cmd.kind === 'opening.publish').length;
            await topicTitle.press('Enter');
            await folder.getByRole('status').filter({ hasText: 'Type the topic’s title' }).waitFor();
            assert.equal(run.commands.filter(cmd => cmd.kind === 'opening.publish').length, publishes);
          }
          const read = await control({ method: 'agent_view', actor, name: 'workspace_topics',
            args: { workspace_id: 'w1', folder_id: parent, limit: 30 } });
          assert.deepEqual(read.items.filter(item => item.title === title).map(item => item.id), [created]);
          await topicTitle.fill('');
          await topicTitle.press('Escape');
          await topicTitle.waitFor({ state: 'detached' });
        } finally {
          release.resolve();
          await page.unroute('**/api/command', intercept);
        }
      };
      const menu = async (row, name) => {
        if (phone && engine === 'chromium') {
          await row.scrollIntoViewIfNeeded();
          const keys = await page.context().newCDPSession(page);
          const b = await row.boundingBox();
          await keys.send('Input.dispatchTouchEvent', { type: 'touchStart',
            touchPoints: [{ x: b.x + 20, y: b.y + b.height / 2, radiusX: 1, radiusY: 1, force: 1 }] });
          try { await page.getByRole('menu', { name, exact: true }).waitFor(); }
          finally { await keys.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await keys.detach(); }
        } else if (phone) {
          await row.focus();
          await page.keyboard.press('Shift+F10');
        } else {
          assert(await page.evaluate(() => document.getSelection()?.isCollapsed), 'secondary click begins without a text selection');
          await row.click({ button: 'right', position: { x: 20, y: 12 } });
        }
        const opened = page.getByRole('menu', { name, exact: true });
        try { await opened.waitFor(); }
        catch (error) {
          run.menuAtFailure = await page.evaluate(() => ({
            menus: [...document.querySelectorAll('[role=menu]')].map(el => [el.getAttribute('aria-label'), el.textContent]),
            selected: document.getSelection()?.toString(), focus: document.activeElement?.outerHTML.slice(0, 500),
          }));
          throw error;
        }
        return opened;
      };
      const checkMenu = async (opened, count, expected) => {
        const items = await opened.getByRole('menuitem').evaluateAll((els, limit) => els.slice(0, limit).map(el =>
          [el.querySelector('.menu-label')?.textContent ?? el.textContent.trim().replace(/▸$/, ''), el.querySelector('[data-glyph]')?.dataset.glyph]), count);
        assert.deepEqual(items, expected);
      };

      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await openRail();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await activate(disclosure);
      await folderName.waitFor();
      await button(controls.outcome[0]).waitFor({ state: 'attached' });
      if (phone) {
        await checkControls(controls.outcome, '1');
        await checkControls(controls.folder, '1');
        await shot('always-visible');
      } else {
        await page.mouse.move(650, 180);
        await checkControls(controls.outcome, '0');
        await checkControls(controls.folder, '0');
        await outcomeName.hover();
        await checkControls(controls.outcome, '1');
        await shot('outcome-hover');
        await folderName.hover();
        await checkControls(controls.folder, '1');
        await shot('folder-hover');
        await page.mouse.move(650, 180);
        await page.keyboard.press('Tab');
        await outcomeName.focus();
        await checkControls(controls.outcome, '1');
        await page.keyboard.press('ArrowRight');
        assert(await button(controls.outcome[1]).evaluate(el => el === document.activeElement));
        await page.keyboard.press('ArrowRight');
        assert(await button(controls.outcome[0]).evaluate(el => el === document.activeElement));
        await folderName.focus();
        await checkControls(controls.folder, '1');
        await shot('folder-focus');
      }
      if (!phone) await folderName.hover();
      await rename(await command('folder.create', () => activate(button(controls.folder[0]))),
        parent, 'Triage ' + width, 'subfolder-rename');
      await activate(folderName);
      await folder.locator(':scope > .ol-folder-body').waitFor({ state: 'hidden' });
      if (!phone) await folderName.hover();
      await activate(button(controls.folder[1]));
      await publish('From the folder pencil ' + width, 'folder-title-line');

      const folderMenu = await menu(folderName, 'This folder');
      await checkMenu(folderMenu, 4, [['New topic inside', 'topic'], ['New folder inside', 'folder-plus'],
        ['Rename folder', 'pencil'], ['Move to', 'moveto']]);
      await shot('folder-menu');
      await activate(folderMenu.getByRole('menuitem', { name: 'New topic inside', exact: true }));
      await publish('From the folder menu ' + width);
      if (!phone) {
        await reopenDuringPublish('');
        await reopenDuringPublish('Different title kept in the reopened line');
      }

      await activate(disclosure);
      await folderName.waitFor({ state: 'hidden' });
      const outcomeMenu = await menu(outcomeName, 'This outcome');
      await checkMenu(outcomeMenu, 4, outcomeMenuOrder);
      await shot('outcome-menu');
      await rename(await command('folder.create',
        () => activate(outcomeMenu.getByRole('menuitem', { name: 'New folder', exact: true }))),
      null, 'Top level ' + width);
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
      if (!phone) {
        await page.getByRole('group', { name: 'Rail spacing' }).getByRole('button', { name: 'Roomy', exact: true }).click();
        await outcomeName.hover();
        await checkControls(controls.outcome, '1');
        await folderName.hover();
        await checkControls(controls.folder, '1');
        await shot('folder-roomy');
      }
      if (!phone) await outcomeName.hover();
      await rename(await command('folder.create', () => activate(button(controls.outcome[0]))),
        null, 'From the outcome glyph ' + width);
      await activate(outcomeName);
      await page.waitForURL(url => url.searchParams.get('workspace') === 'w1');
      await activate(page.locator('#outcome-menu'));
      const headerMenu = page.getByRole('menu', { name: 'This outcome', exact: true });
      await headerMenu.waitFor();
      await checkMenu(headerMenu, 4, outcomeMenuOrder);
      await shot('outcome-title-menu');
      await rename(await command('folder.create',
        () => activate(headerMenu.getByRole('menuitem', { name: 'New folder', exact: true }))),
      null, 'From the outcome header ' + width);
      assert.deepEqual(run.pageErrors, []);
    } catch (error) {
      run.failure = error.stack;
      await page.screenshot({ path: out + '/' + width + '-failure.png' }).catch(() => {});
      throw error;
    } finally {
      await page.context().close();
    }
  }
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
  assert.equal(report.fixtureExit.code, 0, report.fixtureErrors);
}
