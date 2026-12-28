import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const folderBadgesOnly = process.argv.includes('--folder-badges-only');
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim(), runs: [] };
const committed = body => {
  assert.equal(body.status, 'committed', JSON.stringify(body));
  return body.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const parent = committed(await control({ method: 'folder', kind: 'folder.create', args: { name: 'Projects' },
    target: { workspace_id: 'w1' }, operation_id: '1048-projects' })).folder.id;
  const spacingTopic = '1048-spacing-topic', spacingName = 'Long folder name for the resting title and unread count';
  for (const receipt of await control({ method: 'navigation_topics', topics: [{ id: spacingTopic, title: 'Unread folder topic' }] })) committed(receipt);
  const spacingFolder = committed(await control({ method: 'folder', kind: 'folder.create',
    args: { name: spacingName, topic_ids: [spacingTopic] }, target: { workspace_id: 'w1' },
    operation_id: '1048-spacing-folder' })).folder.id;
  committed(await control({ method: 'agent_message', operation_id: '1048-unread', sender: agent, topic_id: spacingTopic,
    join: true, whole_topic: true, post_args: { divergence_reason: 'A separate message for the unread fixture.' },
    body: 'An unread message inside the long-named folder.' }));
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of folderBadgesOnly ? [1280] : [1280, 390]) {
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
        if (phone) {
          if (!await page.locator('#rail').evaluate(el => el.classList.contains('open'))) await page.locator('#rail-open').tap();
          await page.locator('#rail.open').waitFor();
        }
        await outcomeName.waitFor();
      };
      const shot = name => page.screenshot({ path: out + '/' + width + '-' + name + '.png' });
      const opacity = label => button(label).evaluate(el => getComputedStyle(el).opacity);
      const checkControls = async (labels, expected) => {
        assert.deepEqual(await Promise.all(labels.map(opacity)), [expected, expected]);
        const [plus, pen] = await Promise.all(labels.map(label => button(label).boundingBox()));
        assert(plus.x + plus.width <= pen.x, 'folder plus precedes the pencil without overlap');
        if (phone && labels === controls.outcome) {
          for (const box of [plus, pen]) assert.deepEqual([box.width, box.height], [40, 36]);
        } else if (phone) assert([plus, pen].every(({ width, height }) => width >= 44 && height >= 44));
        assert.deepEqual(await Promise.all(labels.map(label => button(label).getAttribute('title'))), [null, null]);
        assert.deepEqual(await Promise.all(labels.map(label => button(label).locator('svg').getAttribute('data-glyph'))), ['folder-plus', 'pencil']);
      };
      const checkRestingFolder = async () => {
        const row = box(spacingFolder), name = row.locator(':scope > .ol-folder-name');
        const count = name.locator('.unread-count');
        const labels = [`New folder inside ${spacingName}`, `New topic in ${spacingName}`];
        await count.waitFor();
        const measure = () => name.evaluate(el => {
          const title = el.querySelector('.ol-folder-title'), marks = el.querySelector('.ol-folder-marks');
          const topic = el.closest('.ol-topics').querySelector('a.nav-item:has(>.topic-rail-title)');
          const topicStyle = getComputedStyle(topic);
          const topicInset = parseFloat(topicStyle.paddingInlineEnd) + parseFloat(topicStyle.borderInlineEndWidth);
          const right = el.getBoundingClientRect().right, titleBox = title.getBoundingClientRect();
          return { inset: right - marks.getBoundingClientRect().right, topicInset, titleWidth: titleBox.width,
            maxTitleWidth: right - topicInset - titleBox.left - marks.getBoundingClientRect().width - parseFloat(getComputedStyle(el).gap),
            clipped: title.scrollWidth > title.clientWidth };
        });
        const check = async density => {
          const facts = await measure();
          assert(Math.abs(facts.inset - facts.topicInset) < 0.5, `${density} unread count shares the topic inset`);
          assert(facts.clipped && Math.abs(facts.titleWidth - facts.maxTitleWidth) < 0.5,
            `${density} long title uses the space up to the count`);
          await checkControls(labels, '0');
          return { density, ...facts };
        };
        const checkActive = async (density, state) => {
          const badge = await count.boundingBox();
          const actions = await Promise.all(labels.map(label => button(label).boundingBox()));
          assert(actions[0].x <= badge.x && actions[1].x + actions[1].width >= badge.x + badge.width - 0.5,
            `${density} ${state} covers the unread count with the creation targets`);
          assert.equal(await count.evaluate(node => getComputedStyle(node.parentElement).opacity), '0');
          const surface = row.locator(':scope > .ol-folder-actions > .ol-folder-create-buttons');
          const fill = await surface.evaluate(el => getComputedStyle(el).backgroundColor);
          assert.notEqual(fill, 'rgba(0, 0, 0, 0)', 'a filled surface keeps the text clear of the controls');
          await shot('folder-' + density.toLowerCase() + '-' + state);
        };
        const checkActiveStates = async density => {
          await name.hover();
          await checkControls(labels, '1');
          await checkActive(density, 'hover');
          await page.mouse.move(650, 180);
          await page.keyboard.press('Tab');
          await name.focus();
          await checkControls(labels, '1');
          await checkActive(density, 'focus');
          await activate(button(labels[1]));
          await page.mouse.move(650, 180);
          const editor = row.getByRole('textbox', { name: `Title of the new topic in ${spacingName}`, exact: true });
          await editor.waitFor();
          assert.equal(await name.getAttribute('aria-expanded'), 'true');
          assert.equal(await count.count(), 0, 'opening the folder clears its aggregate unread badge');
          await editor.press('Escape');
          await name.locator('.glyph').click();
          await count.waitFor();
        };
        const spacing = page.getByRole('group', { name: 'Rail spacing' });
        const choose = async density => {
          await page.locator('#settings-open').click();
          await page.locator('#settings-dialog [data-section="Side rail"]').click();
          await spacing.getByRole('button', { name: density, exact: true }).click();
          await page.keyboard.press('Escape');
        };
        run.spacing = [];
        for (const [density, width] of [['Compact', 264], ['Regular', 280]]) {
          await choose(density);
          await page.mouse.move(650, 180);
          const railWidth = (await page.locator('#rail').boundingBox()).width;
          assert.equal(railWidth, width, density + ' uses its shipped rail width');
          run.spacing.push({ ...await check(density), railWidth });
          if (density === 'Regular') await shot('folder-regular-at-rest');
          await checkActiveStates(density);
        }
        await outcomeName.focus();
        await page.locator('#topic-title').click();
      };
      const checkSelectedFolder = async () => {
        const folder = box(spacingFolder);
        const name = folder.locator(':scope > .ol-folder-name');
        const badge = name.locator('.unread-count');
        const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
        await name.click({ modifiers: [modifier] });
        assert.equal(await name.getAttribute('aria-selected'), 'true');
        assert.equal(await page.locator('html').getAttribute('data-look'), 'paper');
        await name.hover();
        const badgeStyle = await badge.evaluate(node => {
          const style = getComputedStyle(node);
          const painter = document.createElement('canvas').getContext('2d');
          painter.fillStyle = style.color;
          const color = painter.fillStyle;
          painter.fillStyle = style.getPropertyValue('--count-ink').trim();
          return { color, token: painter.fillStyle };
        });
        const verifyOutline = async state => {
          const row = await name.boundingBox();
          const icons = await folder.locator('.ol-folder-create-buttons').boundingBox();
          const png = await page.screenshot({ path: out + '/1280-selected-folder-' + state + '.png', scale: 'css' });
          return page.evaluate(async ({ url, row, icons }) => {
            const img = new Image();
            img.src = url;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const pixels = canvas.getContext('2d');
            pixels.drawImage(img, 0, 0);
            const matches = (x, y) => {
              const [red, green, blue] = pixels.getImageData(x, y, 1, 1).data;
              return red === 72 && green === 140 && blue === 131;
            };
            const edges = [row.y, row.y + row.height - 1];
            return edges.map(edge => {
              const line = [Math.floor(edge), Math.ceil(edge)].find(y => matches(Math.round(row.x + 10), y));
              const left = Math.ceil(icons.x);
              const right = Math.floor(icons.x + icons.width);
              if (line === undefined || right <= left) return false;
              for (let x = left; x < right; x++) {
                if (!matches(x, line)) return false;
              }
              return true;
            });
          }, { url: 'data:image/png;base64,' + png.toString('base64'), row, icons });
        };
        const hover = await verifyOutline('hover');
        await button(`New topic in ${spacingName}`).click();
        await page.mouse.move(650, 180);
        const open = await verifyOutline('editor');
        await folder.getByRole('textbox', { name: `Title of the new topic in ${spacingName}`, exact: true }).press('Escape');
        await page.getByRole('button', { name: 'Clear selection' }).click();
        run.selectedFolder = { badge: badgeStyle.color, hover, open };
        assert.deepEqual(run.selectedFolder, {
          badge: badgeStyle.token, hover: [true, true], open: [true, true],
        });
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
        await page.waitForURL(url => url.searchParams.get('topic') === result.topic.id && !url.hash);
        await page.locator('body[data-ready=true]').waitFor();
        const read = await control({ method: 'agent_view', actor, name: 'workspace_topics',
          args: { workspace_id: 'w1', folder_id: parent, limit: 30 } });
        assert.equal(read.items.find(topic => topic.id === result.topic.id)?.home, parent);
        await page.locator('#topic-title').filter({ hasText: title }).waitFor();
        if (phone) await page.locator('#rail:not(.open)').waitFor({ state: 'attached' });
        await openRail();
        await folder.locator(`:scope > .ol-folder-body .ol-folder-topics a[data-topic-id="${result.topic.id}"][aria-current=page]`).waitFor();
        return result.topic.id;
      };
      const reopenDuringPublish = async (nextTitle, refused = false) => {
        const title = `${refused ? 'Refused' : 'Published'} while ${nextTitle ? 'a new title was typed' : 'the pencil was reopened'}`;
        const held = Promise.withResolvers(), release = Promise.withResolvers();
        const intercept = async route => {
          if (route.request().postDataJSON().kind !== 'opening.publish') return route.continue();
          try {
            const request = route.request().postDataJSON();
            const response = await route.fetch({ timeout: 8000, ...(refused ? {
              postData: { ...request, expected: { ...request.expected, opening_revision: 0 } },
            } : {}) });
            held.resolve(await response.json());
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
          const receipt = await held.promise;
          if (refused) {
            assert.equal(receipt.recorded, true);
            assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
          }
          await activate(button(controls.folder[1]));
          assert.equal(await topicTitle.getAttribute('aria-busy'), 'true', 'the shipped pencil keeps its busy line open');
          if (nextTitle) await topicTitle.fill(nextTitle);
          release.resolve();
          if (!nextTitle && !refused) {
            const id = committed(receipt).topic.id;
            await page.waitForURL(url => url.searchParams.get('topic') === id);
            await topicTitle.waitFor({ state: 'detached' });
            const read = await control({ method: 'agent_view', actor, name: 'workspace_topics',
              args: { workspace_id: 'w1', folder_id: parent, limit: 30 } });
            assert.deepEqual(read.items.filter(item => item.title === title).map(item => item.id), [id]);
            return;
          }
          await topicTitle.and(page.locator('input:not([aria-busy])')).waitFor();
          assert.equal(await topicTitle.inputValue(), nextTitle || (refused ? title : ''));
          assert.equal(new URL(page.url()).search, before, 'an old or refused publication keeps the current topic');
          const status = folder.locator(':scope > .rail-line .one-line-state');
          if (refused && !nextTitle) {
            assert.equal(await status.textContent(), receipt.error.message);
            await status.waitFor();
          } else if (nextTitle) {
            await status.waitFor({ state: 'hidden' });
          } else {
            const publishes = run.commands.filter(cmd => cmd.kind === 'opening.publish').length;
            await topicTitle.press('Enter');
            await folder.getByRole('status').filter({ hasText: 'Type the topic’s title' }).waitFor();
            assert.equal(run.commands.filter(cmd => cmd.kind === 'opening.publish').length, publishes);
          }
          const read = await control({ method: 'agent_view', actor, name: 'workspace_topics',
            args: { workspace_id: 'w1', folder_id: parent, limit: 30 } });
          const created = read.items.filter(item => item.title === title).map(item => item.id);
          assert.deepEqual(created, refused ? [] : [committed(receipt).topic.id]);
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

      await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await openRail();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await activate(disclosure);
      await folderName.waitFor();
      await button(controls.outcome[0]).waitFor({ state: 'attached' });
      if (phone) {
        await checkControls(controls.outcome, '1');
        await checkControls(controls.folder, '1');
        assert.equal(await folderName.evaluate(el => getComputedStyle(el).paddingInlineEnd), '88px');
        await shot('always-visible');
      } else {
        await page.mouse.move(650, 180);
        await checkRestingFolder();
        await checkSelectedFolder();
        if (folderBadgesOnly) {
          assert.deepEqual(run.pageErrors, []);
          continue;
        }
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
        await reopenDuringPublish('', true);
        await reopenDuringPublish('Keep a newer title after a refusal', true);
        const beforeBackground = new URL(page.url()).search;
        await folderName.hover();
        await activate(button(controls.folder[1]));
        await topicTitle.fill('Saved into the folder by an outside press');
        const background = await command('opening.publish', () => page.locator('#topic-title').click());
        await topicTitle.waitFor({ state: 'detached' });
        assert.equal(new URL(page.url()).search, beforeBackground);
        await folder.locator(`:scope > .ol-folder-body .ol-folder-topics a[data-topic-id="${background.topic.id}"]`).waitFor();
      }

      await activate(disclosure);
      await folderName.waitFor({ state: 'hidden' });
      const outcomeMenu = await menu(outcomeName, 'This outcome');
      await checkMenu(outcomeMenu, 6, [
        [phone ? 'Open in new tab' : 'Open in new tab⌘-click', 'openpage'], ['Expand', 'unfold'], ...outcomeMenuOrder,
      ]);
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
