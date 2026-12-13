import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, verified: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const longName = 'Original ' + 'x'.repeat(291);
const ids = ['undo-alpha', 'undo-beta', 'undo-gamma', 'undo-alias'];
let browser, page;

try {
  const { actor, origin } = await control({ method: 'ready' });
  (await control({ method: 'navigation_topics', topics: [...ids, 'one-only'].map(id => ({ id, title: id })) })).forEach(committed);
  const folderCommand = (kind, args, operation_id) => control({ method: 'folder', kind, args,
    target: { workspace_id: 'w1' }, operation_id }).then(committed);
  const make = async (name, operation, args = {}) => (await folderCommand('folder.create', { name, ...args }, operation)).folder.id;
  const root = await make(longName, 'undo958-folder', { topic_ids: ids.slice(0, 3) });
  const children = [
    await make('First child', 'undo958-first', { parent_id: root }),
    await make('Second child', 'undo958-second', { parent_id: root })
  ];
  const sibling = await make('Later sibling', 'undo958-sibling');
  await folderCommand('folder.place', { mode: 'alias', dest: root, topic_ids: [ids[3]] }, 'undo958-alias');
  const onlyFolders = await make('Only folders', 'undo958-only-folders');
  await make('Only child', 'undo958-only-child', { parent_id: onlyFolders });
  const onlyTopics = await make('Only topics', 'undo958-only-topics', { topic_ids: ['one-only'] });
  const empty = await make('Empty', 'undo958-empty');
  const order = await control({ method: 'order_as', workspace_id: 'w1',
    ids: [ids[2], ids[0], ids[3], ids[1]], operation_id: 'undo958-order' });
  const view = args => control({ method: 'agent_view', actor, name: 'workspace_topics',
    args: { workspace_id: 'w1', limit: 30, ...args } });
  const initial = await view({ scope: 'root' });
  const before = initial.folders.map(({ revision, ...row }) => row);
  const placements = async () => (await view({})).items.filter(item => ids.includes(item.id))
    .map(({ id, home, aliases }) => ({ id, home, aliases }));
  const originalPlacements = await placements();
  browser = engine === 'chromium' ? await chromium.launch({ executablePath: process.env.AIM_CHROME }) : await webkit.launch();

  for (const phone of [false, true]) {
    const width = phone ? 390 : 1280, height = phone ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const label = phone ? 'phone-outcome' : 'desktop-topic';
    await page.goto(origin + (phone ? '/?workspace=w1' : '/?topic=undo-alpha'));
    await page.locator('body[data-ready=true]').waitFor();
    const outline = page.locator('#outline');
    if (phone && !await outline.isVisible()) await page.locator('#rail-open').tap();
    const workspace = outline.locator('.ol-outcome[data-workspace-id=w1]');
    const disclosure = workspace.locator('.ol-disclosure').first();
    const folder = id => workspace.locator(`.ol-folder[data-folder-id="${id}"]`);
    const heading = folder(root).locator(':scope > .ol-folder-name');
    const rowIds = () => folder(root).locator(':scope > .ol-folder-body > .ol-folder-topics a[data-topic-id]')
      .evaluateAll(rows => rows.map(row => row.dataset.topicId));
    const rootTopic = id => workspace.locator(`.ol-topic-list a[data-topic-id="${id}"]`);
    const menu = page.getByRole('menu', { name: 'This folder' });
    const toast = page.locator('.kept-dossier-toast');
    const undo = toast.getByRole('button', { name: 'Undo', exact: true });
    const click = locator => phone ? locator.tap() : locator.click();
    let touch;
    const openMenu = async (target = heading) => {
      if (phone && engine === 'chromium') {
        touch ??= await context.newCDPSession(page);
        await target.scrollIntoViewIfNeeded();
        const { x, y, height } = await target.boundingBox();
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 20, y: y + height / 2 }] });
        try { await menu.waitFor(); }
        finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
      } else if (phone) {
        await target.focus();
        await page.keyboard.press('Shift+F10');
      } else {
        await target.click({ button: 'right' });
      }
      await menu.waitFor();
    };
    const run = async (kind, action) => {
      const answer = page.waitForResponse(res => res.url().endsWith('/api/command') &&
        res.request().postDataJSON().kind === kind);
      await action();
      return committed(await (await answer).json());
    };
    const name = page.getByRole('textbox', { name: 'Folder name' });
    const editName = async (words, target) => {
      await openMenu(target);
      const item = menu.getByRole('menuitem', { name: 'Rename folder', exact: true });
      await click(item);
      await name.fill(words);
    };
    const rename = async (words, target) => {
      await editName(words, target);
      return run('folder.rename', () => name.press('Enter'));
    };
    const checkToast = async (words, image) => {
      assert.equal(await toast.getByRole('status').textContent(), words);
      const box = await undo.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height);
      await page.screenshot({ path: `${out}/${label}-${image}.png` });
    };

    if (await disclosure.getAttribute('aria-expanded') === 'false') await click(disclosure);
    await heading.waitFor();
    if (await heading.getAttribute('aria-expanded') === 'false') await click(heading);
    await folder(root).locator(`a[data-topic-id="${ids[3]}"]`).waitFor();
    const originalOrder = await rowIds();
    assert.deepEqual(originalOrder, order.ids);

    const selection = page.getByRole('group', { name: 'Topic selection', exact: true });
    if (!phone) {
      await folder(root).locator(`a[data-topic-id="${ids[1]}"]`).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
      await selection.waitFor();
    }
    const renamed = await rename('Renamed for Undo');
    await heading.locator('.ol-folder-title').getByText('Renamed for Undo', { exact: true }).waitFor();
    const shortName = longName.slice(0, 39) + '…';
    await checkToast(`Renamed “${shortName}” to “Renamed for Undo”`, 'rename');
    const restoredName = await run('folder.edit_undo', () => click(undo));
    assert.equal(restoredName.undo_of, renamed.undo.operation_id);
    assert.equal(restoredName.folder.name, longName);
    await heading.locator('.ol-folder-title').getByText(longName, { exact: true }).waitFor();
    if (!phone) {
      assert.equal(await selection.getByText('Saving…', { exact: true }).isVisible(), false);
      await selection.getByRole('button', { name: 'Clear topic selection', exact: true }).click();
    }

    await openMenu();
    const removed = await run('folder.delete', () => click(menu.getByRole('menuitem', { name: /^Delete folder/ })));
    await folder(root).waitFor({ state: 'detached' });
    for (const id of ids.slice(0, 3)) await rootTopic(id).waitFor();
    await checkToast(`Deleted folder “${shortName}”: 3 topics and 2 folders moved up`, 'delete');
    await rootTopic(ids[1]).focus();
    const restored = await run('folder.edit_undo', () => click(undo));
    assert.equal(restored.undo_of, removed.undo.operation_id);
    assert.equal(restored.folder.id, root);
    for (const id of ids.slice(0, 3)) await rootTopic(id).waitFor({ state: 'detached' });
    for (const id of children) await folder(root).locator(`.ol-folder[data-folder-id="${id}"]`).waitFor();
    for (const id of ids) await folder(root).locator(`a[data-topic-id="${id}"]`).waitFor();
    assert.deepEqual(await rowIds(), originalOrder);
    const after = await view({ scope: 'root' });
    assert.deepEqual(after.folders.map(({ revision, ...row }) => row), before);
    assert.deepEqual(await placements(), originalPlacements);
    assert.deepEqual(after.order, order);
    await page.screenshot({ path: `${out}/${label}-restored.png` });
    if (!phone) {
      for (const [id, words] of [
        [onlyFolders, 'Deleted folder “Only folders”: 1 folder moved up'],
        [onlyTopics, 'Deleted folder “Only topics”: 1 topic moved up'],
        [empty, 'Deleted folder “Empty”']
      ]) {
        await openMenu(folder(id).locator(':scope > .ol-folder-name'));
        await run('folder.delete', () => click(menu.getByRole('menuitem', { name: /^Delete folder/ })));
        await folder(id).waitFor({ state: 'detached' });
        assert.equal(await toast.getByRole('status').textContent(), words);
        await run('folder.edit_undo', () => click(undo));
        await folder(id).waitFor();
      }

      const siblingHeading = folder(sibling).locator(':scope > .ol-folder-name');
      await rename('Recent sibling', siblingHeading);
      await toast.getByText('Renamed “Later sibling” to “Recent sibling”', { exact: true }).waitFor();
      await editName('Rename across navigation');
      let releaseReply, confirmKept;
      const pendingReply = new Promise(resolve => { releaseReply = resolve; });
      const kept = new Promise(resolve => { confirmKept = resolve; });
      let prematureUndos = 0;
      const holdRename = async route => {
        const request = route.request().postDataJSON();
        if (request.kind === 'folder.edit_undo') prematureUndos++;
        if (request.kind !== 'folder.rename') return route.continue();
        const response = await route.fetch();
        confirmKept(committed(await response.json()));
        await pendingReply;
        await route.fulfill({ response });
      };
      await page.route('**/api/command', holdRename);
      try {
        await name.press('Enter');
        const keptRename = await kept;
        await click(undo);
        assert.equal(await name.isVisible(), true, 'the previous Undo does not interrupt an in-flight rename');
        await click(workspace.locator('.ol-name').first());
        await page.waitForURL('**/?workspace=w1');
        releaseReply();
        const currentToast = toast.getByText(/to “Rename across navigation”/);
        const check = page.getByRole('button', { name: 'Check change', exact: true });
        await currentToast.or(check).first().waitFor();
        if (await check.isVisible()) await click(check);
        await currentToast.waitFor();
        assert.equal(prematureUndos, 0);
        await page.unroute('**/api/command', holdRename);
        const restored = await run('folder.edit_undo', () => click(undo));
        assert.equal(restored.undo_of, keptRename.undo.operation_id);
        assert.equal(restored.folder.name, longName);
      } finally {
        releaseReply();
        await page.unroute('**/api/command', holdRename);
      }
      await rename('Later sibling', siblingHeading);

      await openMenu();
      const created = await run('folder.create', () => click(menu.getByRole('menuitem', { name: 'New folder inside' })));
      await name.fill('Named while Undo is offered');
      let acknowledgeName, nameKept;
      const pendingName = new Promise(resolve => { acknowledgeName = resolve; });
      const keptName = new Promise(resolve => { nameKept = resolve; });
      const holdName = async route => {
        if (route.request().postDataJSON().kind !== 'folder.rename') return route.continue();
        const response = await route.fetch();
        committed(await response.json());
        nameKept();
        await pendingName;
        await route.fulfill({ response });
      };
      await page.route('**/api/command', holdName);
      try {
        await name.press('Enter');
        await keptName;
        const undone = await run('folder.place_undo', async () => {
          await click(undo);
          await undo.waitFor({ state: 'hidden' });
          acknowledgeName();
        });
        assert.equal(undone.undo_of, created.undo.operation_id);
        await folder(created.folder.id).waitFor({ state: 'detached' });
      } finally {
        acknowledgeName();
        await page.unroute('**/api/command', holdName);
      }
    }
    if (phone) {
      await editName('Keep me after the toast');
      const now = Date.now();
      await page.clock.install({ time: new Date(now) });
      await page.clock.pauseAt(new Date(now + 1000));
      await run('folder.rename', () => name.press('Enter'));
      await undo.waitFor();
      await page.clock.fastForward(5999);
      assert(await undo.isVisible(), 'Undo is offered for six seconds');
      await page.clock.fastForward(1);
      await undo.waitFor({ state: 'hidden' });
      assert.equal((await view({ scope: 'root' })).folders.find(row => row.id === root).name, 'Keep me after the toast');
    }
    assert.deepEqual(faults, []);
    report.verified.push({ label, originalOrder, rename: renamed.undo.operation_id, deletion: removed.undo.operation_id,
      menu: phone ? (engine === 'chromium' ? 'touch hold' : 'Shift+F10 with touch actions') : 'right click' });
    await context.close();
  }
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
