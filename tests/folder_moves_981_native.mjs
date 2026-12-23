import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { waitForRail } from './wait_for_rail.mjs';

const [out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { passed: false, commands: [], errors: [] };
let browser, serial = 0;
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

try {
  const { actor, origin } = await control({ method: 'ready' });
  const topic = 'move-folder-topic';
  const other = 'folder-move-other-outcome';
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: other, title: 'Other outcome' }] }))[0]);
  committed((await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Folder contents' }] }))[0]);
  const create = args => control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id: 'w1' }, operation_id: `folder981-create-${++serial}` }).then(committed);
  const moving = (await create({ name: 'Moving', topic_ids: [topic] })).folder.id;
  const destination = (await create({ name: 'Destination' })).folder.id;
  const sibling = (await create({ name: 'Other folder' })).folder.id;
  const child = (await create({ name: 'Child', parent_id: moving })).folder.id;
  const deep = [];
  for (let i = 0; i < 7; i++) deep.push((await create({
    name: `Depth ${i + 1}`, ...(i ? { parent_id: deep[i - 1] } : {}),
  })).folder.id);
  const longName = 'LongFolderName'.repeat(24) + 'End';
  await create({ name: longName });
  const view = () => control({ method: 'agent_view', actor, name: 'workspace_topics', args: { workspace_id: 'w1', scope: 'root' } });
  const outcome = page => page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const heading = (page, id) => outcome(page).locator(`.ol-folder[data-folder-id="${id}"] > .ol-folder-name`);
  const undo = page => page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const menu = (page, label) => page.getByRole('menu', { name: label, exact: true });
  const destinations = page => menu(page, 'Move folder to');
  const expectMenuLayout = async page => {
    const menu = destinations(page);
    const layout = await menu.evaluate(menu => ({
      width: menu.getBoundingClientRect().width,
      noHorizontalScroll: menu.scrollWidth <= menu.clientWidth + 1,
      names: [...menu.querySelectorAll('.menu-description > span')].map(row => row.textContent),
      allOneLine: [...menu.querySelectorAll('.menu-description > *')].every(row => {
        const css = getComputedStyle(row);
        return css.whiteSpace === 'nowrap' && css.textOverflow === 'ellipsis';
      }),
    }));
    assert(layout.width <= 320 && layout.noHorizontalScroll && layout.allOneLine, JSON.stringify(layout));
    assert.deepEqual(layout.names, ['Destination', 'Other folder', ...deep.slice(0, 6).map((_, i) => `Depth ${i + 1}`),
      longName, 'Top level · here']);
    assert.equal(await menu.getByRole('menuitem', { name: longName, exact: true }).getAttribute('aria-description'), longName);
  };
  const open = async row => { if (await row.getAttribute('aria-expanded') === 'false') await row.click(); };
  const expectParent = (page, id, parent) => waitForRail(page, ({ id, parent }) => {
    const row = document.querySelector(`#outline .ol-folder[data-folder-id="${id}"]`);
    return row && (row.parentElement.closest('.ol-folder')?.dataset.folderId ?? null) === parent;
  }, { id, parent });
  const expectRoot = (page, ids) => waitForRail(page, ids => {
    const rows = document.querySelectorAll('#outline .ol-outcome[data-workspace-id=w1] .ol-folder-list > .ol-folder');
    return ids.every((id, index) => rows[index]?.dataset.folderId === id);
  }, ids);
  const commit = (page, kind, action) => Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === kind),
    action(),
  ]).then(async ([response]) => committed(await response.json()));
  const tag = page => page.locator('.ol-topic-drag-tag');
  const line = page => page.locator('.ol-topic-drop-line');
  const point = async (locator, edge = false) => {
    const box = await locator.boundingBox();
    assert(box, 'The native gesture target must be on screen.');
    return { x: box.x + box.width / 2, y: box.y + (edge ? 2 : box.height / 2) };
  };
  const hover = async (page, to, edge = false) => {
    const { x, y } = await point(to, edge);
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.move(x + 1, y);
  };
  const drag = async (page, from, to, edge = false) => {
    const { x, y } = await point(from);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y, { steps: 3 });
    await tag(page).filter({ hasText: 'Folder · 1 topic' }).waitFor();
    await hover(page, to, edge);
  };

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const page = await desktop.newPage(), mirror = await desktop.newPage();
  const ready = async page => {
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command')) {
        const body = request.postDataJSON();
        if (body.kind?.startsWith('folder.') || body.kind === 'outline.order_set') report.commands.push(body.kind);
      }
    });
    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    if (!await page.locator('#rail').isVisible()) await page.locator('#rail-open').click();
    await open(outcome(page).locator('.ol-disclosure'));
    await heading(page, moving).waitFor();
  };
  await ready(page);
  await ready(mirror);
  const opened = await view();
  assert.equal(opened.folders.find(folder => folder.id === child).parent_id, moving);

  await open(heading(page, moving));
  for (const id of deep.slice(0, -1)) await open(heading(page, id));
  const ownHeader = outcome(page).locator(':scope > .ol-row');
  const otherHeader = page.locator(`#outline .ol-outcome[data-workspace-id="${other}"] > .ol-row`);
  const movingHeader = heading(page, moving);
  for (const target of [movingHeader, heading(page, child), heading(page, deep.at(-1)), ownHeader, otherHeader]) {
    const before = report.commands.length;
    await target.scrollIntoViewIfNeeded();
    await drag(page, heading(page, moving), target);
    // The held block marks its current slot. The root can also stay put.
    const held = target === movingHeader;
    assert.equal(await page.locator('[data-folder-drop]').count(), held || target === ownHeader ? 1 : 0,
      'dragging over ' + await target.textContent() + ', cue on ' + await page.locator('[data-folder-drop]').allTextContents());
    assert.equal(await line(page).isVisible(), held);
    await page.mouse.up();
    await tag(page).waitFor({ state: 'detached' });
    assert.equal(report.commands.length, before);
    await expectParent(page, moving, null);
  }

  const dest = heading(page, destination);
  await drag(page, heading(page, moving), dest);
  await dest.and(page.locator('[data-folder-drop=inside]')).waitFor();
  await dest.and(page.locator('[aria-expanded=true]')).waitFor();
  await page.screenshot({ path: out + '/folder-drag-desktop.png' });
  const inside = await commit(page, 'folder.place', () => page.mouse.up());
  assert.equal(inside.order, undefined);
  await expectParent(page, moving, destination);
  await expectParent(mirror, moving, destination);
  await expectParent(mirror, child, moving);

  await drag(page, heading(page, moving), ownHeader);
  await dest.and(page.locator('[data-folder-drop=before]')).waitFor();
  await line(page).waitFor();
  const placed = await commit(page, 'folder.place', () => page.mouse.up());
  assert.deepEqual(placed.order.entries.slice(0, 2), [
    { kind: 'folder', id: moving }, { kind: 'folder', id: destination },
  ]);
  await expectParent(page, moving, null);
  await expectParent(mirror, moving, null);
  const restored = await commit(page, 'folder.place_undo', () => undo(page).click());
  assert.equal(restored.undo_of, placed.undo.operation_id);
  assert.deepEqual(restored.order.entries, []);
  await expectParent(page, moving, destination);
  await expectParent(mirror, moving, destination);
  await expectParent(mirror, child, moving);
  await drag(page, heading(page, moving), ownHeader);
  await dest.and(page.locator('[data-folder-drop=before]')).waitFor();
  await commit(page, 'folder.place', () => page.mouse.up());
  await expectParent(page, moving, null);

  await drag(page, heading(page, moving), heading(page, sibling), true);
  await line(page).waitFor();
  await commit(page, 'outline.order_set', () => page.mouse.up());
  await expectRoot(page, [destination, moving, sibling]);
  await heading(page, moving).focus();
  const mod = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
  await commit(page, 'outline.order_set', () => page.keyboard.press(mod + '+ArrowUp'));
  await expectRoot(page, [moving, destination, sibling]);
  assert.equal(await heading(page, moving).evaluate(el => document.activeElement === el), true);
  await commit(page, 'outline.order_set', () => page.keyboard.press(mod + '+ArrowDown'));
  await expectRoot(page, [destination, moving, sibling]);
  await commit(page, 'outline.order_set', () => page.keyboard.press(mod + '+ArrowUp'));
  await expectRoot(page, [moving, destination, sibling]);
  const first = report.commands.length;
  await page.keyboard.press(mod + '+ArrowUp');
  await page.waitForTimeout(120);
  assert.equal(report.commands.length, first);

  await page.keyboard.press('Shift+F10');
  await menu(page, 'This folder').getByRole('menuitem', { name: /Move to/ }).press('Enter');
  await destinations(page).waitFor();
  await expectMenuLayout(page);
  await page.screenshot({ path: out + '/folder-move-menu-desktop.png' });
  let pauseRootRead = true, releaseRootRead;
  const projection = new Promise(resolve => { releaseRootRead = resolve; });
  const rootRead = page.waitForRequest(request => {
    if (!request.url().endsWith('/api/view')) return false;
    const { name, args } = request.postDataJSON();
    return name === 'workspace_topics' && args.scope === 'root' && args.workspace_id === 'w1';
  });
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (pauseRootRead && name === 'workspace_topics' && args.scope === 'root' && args.workspace_id === 'w1') await projection;
    await route.continue();
  });
  try {
    await commit(page, 'folder.move', () => destinations(page).getByRole('menuitem', { name: 'Destination', exact: true }).press('Enter'));
    await rootRead;
    const requests = report.commands.length;
    await heading(page, moving).focus();
    await page.keyboard.press(mod + '+ArrowDown');
    await page.getByText('Wait for the folder move to finish.', { exact: true }).waitFor({ state: 'attached' });
    assert.equal(report.commands.length, requests);
  } finally {
    pauseRootRead = false;
    releaseRootRead();
  }
  await expectParent(page, moving, destination);
  await commit(page, 'folder.move_undo', () => undo(page).click());
  await expectParent(page, moving, null);

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
  const phone = await phoneContext.newPage();
  await ready(phone);
  assert.equal(await heading(phone, moving).getAttribute('draggable'), 'false');
  const finger = await point(heading(phone, moving));
  const cdp = await phoneContext.newCDPSession(phone);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
  await menu(phone, 'This folder').waitFor();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await menu(phone, 'This folder').getByRole('menuitem', { name: /Move to/ }).tap();
  const bounds = await destinations(phone).boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844);
  await expectMenuLayout(phone);
  await phone.screenshot({ path: out + '/folder-move-menu-phone.png' });
  await commit(phone, 'folder.move', () => destinations(phone).getByRole('menuitem', { name: 'Destination', exact: true }).tap());
  await expectParent(mirror, moving, destination);
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(out + '/native.json', JSON.stringify(report, null, 2));
  assert.equal(report.fixture.code, 0, errors());
}
