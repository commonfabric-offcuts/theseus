// node tests/positioned_rail_drop_1623_native.mjs OUT chromium|webkit
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  build: pencilBuild(['folder-drag.mjs', 'folder-selection.mjs', 'outline-rail.mjs']),
  cases: [], errors: [],
};
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
function committed(receipt) {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const workspace_id = 'positioned-rail-' + engine;
  (await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Trail records' }] })).map(committed);
  const titles = ['Trip notes', 'Mileage', 'Water', 'Camp', 'Weather', 'Closures'];
  const topics = titles.map((title, i) => ({ workspace_id, title, id: workspace_id + '-' + i }));
  const [held, first, second, third, rootTopic, closedTopic] = topics.map(topic => topic.id);
  (await control({ method: 'navigation_topics', topics })).map(committed);
  const create = async (name, topic_ids) => committed(await control({ method: 'folder', kind: 'folder.create',
    args: { name, topic_ids }, target: { workspace_id }, operation_id: workspace_id + '-' + name })).folder.id;
  const openFolder = await create('Daily logs', [first, second, third]);
  const closedFolder = await create('Updates', [closedTopic]);
  const movingFolder = await create('Expedition', []);

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.engine = browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  const writes = report.writes = [];
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const write = request.postDataJSON();
    if (write.kind.startsWith('folder.') || write.kind === 'outline.order_set') {
      const { kind, args, operation_id, target, expected: { folder_revision, order_revision } } = write;
      writes.push({ kind, args, operation_id, target, folder_revision, order_revision });
    }
  });
  const receipts = report.receipts = [];
  page.on('response', async response => {
    const request = response.request();
    if (!request.url().endsWith('/api/command')) return;
    const write = request.postDataJSON();
    if (!writes.some(each => each.operation_id === write.operation_id)) return;
    const { operation_id, status, error } = await response.json();
    receipts.push({ operation_id, status, error });
  });
  await page.addInitScript(() => localStorage.setItem('theseus-rail-spacing', 'roomy'));
  await page.goto(origin + '/?topic=' + rootTopic);
  await page.locator('body[data-ready=true]').waitFor();
  report.served = await verifyPencilBuild(page, report.build);
  const tree = page.locator(`.ol-outcome[data-workspace-id="${workspace_id}"]`);
  const folder = id => tree.locator(`.ol-folder[data-folder-id="${id}"]`);
  const title = id => folder(id).locator(':scope > .ol-folder-name');
  const rootRows = tree.locator('.ol-folder-list').first();
  const activeRows = id => folder(id).locator(':scope > .ol-folder-body .ol-folder-children').first();
  const topic = (list, id) => list.locator(`:scope > a[data-topic-id="${id}"]`);
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo' });
  const line = page.locator('.ol-topic-drop-line:not([hidden])');
  const open = async row => { if (await row.getAttribute('aria-expanded') === 'false') await row.click(); };
  await open(tree.locator('.ol-disclosure'));
  await open(title(openFolder));
  const children = activeRows(openFolder);
  await topic(children, first).waitFor();
  const keys = list => list.evaluate(el => [...el.children].flatMap(row => row.dataset.topicId ? ['topic:' + row.dataset.topicId]
    : row.dataset.folderId ? ['folder:' + row.dataset.folderId] : []));
  async function expectOrder(list, expectedKeys) {
    await list.evaluate((el, expected) => new Promise((resolve, reject) => {
      const check = () => {
        const current = [...el.children].flatMap(row => row.dataset.topicId ? ['topic:' + row.dataset.topicId]
          : row.dataset.folderId ? ['folder:' + row.dataset.folderId] : []);
        if (JSON.stringify(current) === JSON.stringify(expected)) {
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        }
      };
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(Error('Expected order ' + JSON.stringify(expected) + ', saw ' + el.innerText));
      }, 5000);
      observer.observe(el, { childList: true });
      check();
    }), expectedKeys);
  }
  const initial = await keys(children);
  assert.equal(initial.length, 3);
  const rootInitial = await keys(rootRows);

  async function drag(label, source, target, fraction, { position = true, alias = false, indent = children } = {}) {
    await source.scrollIntoViewIfNeeded();
    const from = await source.boundingBox(), to = await target.boundingBox();
    const x = from.x + from.width / 2, y = from.y + from.height / 2;
    const tx = to.x + to.width / 2, ty = to.y + to.height * fraction;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 14, y, { steps: 5 });
      await page.locator('.ol-topic-drag-tag').waitFor();
      if (alias) await page.keyboard.down('Alt');
      await page.mouse.move(tx, ty, { steps: 8 });
      await page.mouse.move(tx + 1, ty);
      if (position) {
        const cue = await line.count() ? await line.boundingBox() : null;
        const level = await indent.boundingBox();
        assert(cue && level && cue.x >= level.x - 1, JSON.stringify({ cue, level }));
      } else {
        assert.equal(await line.count(), 0);
      }
      await page.screenshot({ path: join(out, engine + '-' + label + '.png') });
    } finally {
      await page.mouse.up();
      if (alias) await page.keyboard.up('Alt');
    }
    await undo.waitFor();
  }

  async function undoDrop(label, start, args, expected, list, original, restore = rootInitial) {
    await expectOrder(list, expected);
    assert.equal(writes.length, start + 1, label);
    const write = writes[start];
    assert.equal(write.kind, 'folder.place');
    assert.deepEqual(write.args, args, label);
    if (args.before || args.after) assert(Number.isSafeInteger(write.order_revision));
    else assert.equal(write.order_revision, undefined);
    assert.equal(write.folder_revision, args.folder_ids?.length === 1 ? 1 : undefined, label);
    await undo.click();
    await expectOrder(list, original);
    await expectOrder(rootRows, restore);
    assert.equal(writes.length, start + 2, label);
    assert.equal(writes[start + 1].kind, 'folder.place_undo');
    assert.equal(writes[start + 1].target.operation_id, write.operation_id);
    report.cases.push({ label, args, order: expected, undo: writes[start + 1].kind });
  }

  for (const [label, anchorIndex, fraction, insert, side] of [
    ['first-inside', 0, .6, 0, 'before'], ['middle', 1, .2, 1, 'before'],
    ['last', 2, .8, 3, 'after'], ['option-alias', 1, .2, 1, 'before'],
  ]) {
    const anchor = initial[anchorIndex];
    const target = label === 'first-inside' ? title(openFolder) : topic(children, anchor.slice('topic:'.length));
    const alias = label === 'option-alias', start = writes.length;
    await drag(label, topic(rootRows, held), target, fraction, { alias });
    const expected = initial.toSpliced(insert, 0, 'topic:' + held);
    if (alias) assert.equal(await topic(rootRows, held).count(), 1);
    await undoDrop(label, start, { mode: alias ? 'alias' : 'move', dest: openFolder, topic_ids: [held], [side]: anchor },
      expected, children, initial);
  }

  const folderStart = writes.length;
  await drag('folder', title(movingFolder), topic(children, initial[1].slice('topic:'.length)), .2);
  await undoDrop('folder', folderStart, { mode: 'move', dest: openFolder, topic_ids: [],
    folder_ids: [movingFolder], before: initial[1] }, initial.toSpliced(1, 0, 'folder:' + movingFolder), children, initial);

  const rootStart = writes.length;
  const rootKey = 'topic:' + rootTopic;
  await drag('root', topic(children, first), topic(rootRows, rootTopic), .2, { indent: rootRows });
  await undoDrop('root', rootStart, { mode: 'move', dest: null, topic_ids: [first], before: rootKey },
    rootInitial.toSpliced(rootInitial.indexOf(rootKey), 0, 'topic:' + first), rootRows, rootInitial);
  await expectOrder(children, initial);

  const closedStart = writes.length;
  await drag('closed', topic(rootRows, held), title(closedFolder), .45, { position: false });
  assert.equal(await title(closedFolder).getAttribute('aria-expanded'), 'false');
  await undoDrop('closed', closedStart, { mode: 'move', dest: closedFolder, topic_ids: [held] },
    rootInitial.filter(key => key !== 'topic:' + held), rootRows, rootInitial);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
