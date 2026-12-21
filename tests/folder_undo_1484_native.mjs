import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const report = { build: pencilBuild(['folder-selection.mjs', 'topic-navigation.mjs', 'outline-rail.mjs']), cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function check(browser, actor, origin, look) {
  const workspace_id = 'trails-' + look;
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Trail maintenance' }] }))[0]);
  const topics = ['Field notes', 'Crew roster', 'Trail maps', 'Tools', 'Bridges', 'Drainage', 'Equipment']
    .map((title, i) => ({ workspace_id, title, id: workspace_id + '-topic-' + i }));
  const ids = topics.map(item => item.id);
  const opened = (await control({ method: 'navigation_topics', topics })).map(committed);
  committed(await control({ method: 'stack_act', sender: actor, message_id: opened[0].message_id,
    kind: 'message.star', args: { starred: true }, operation_id: workspace_id + '-star' }));
  let serial = 0;
  const create = async args => committed(await control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id }, operation_id: workspace_id + '-create-' + ++serial })).folder.id;
  const parent = await create({ name: 'Operations', topic_ids: [ids[2]] });
  const source = await create({ name: 'Inspection', parent_id: parent, topic_ids: ids.slice(3, 5) });
  const other = await create({ name: 'Repairs', parent_id: parent, topic_ids: ids.slice(5) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const state = { source, other, parent, look, cycles: [], errors: [], reads: [] };
  report.cases.push(state);
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-rail-spacing', 'roomy');
  }, look);
  const tree = page.locator(`#outline .ol-outcome[data-workspace-id="${workspace_id}"]`);
  const name = id => tree.locator(`.ol-folder[data-folder-id="${id}"] > .ol-folder-name`);
  const row = (folder, index = 3) => tree.locator(`.ol-folder[data-folder-id="${folder}"] > .ol-folder-body > .ol-folder-topics a.nav-item[data-topic-id="${ids[index]}"]`);
  const tag = page.locator('.ol-topic-drag-tag');
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const open = async el => { if (await el.getAttribute('aria-expanded') === 'false') await el.click(); };
  const center = async el => {
    const { x, y, width, height } = await el.boundingBox();
    return [x + width / 2, y + height / 2];
  };
  const action = async (kind, run) => {
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/command') &&
      r.request().postDataJSON().kind === kind), run()]);
    return committed(await response.json());
  };
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = false;
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (!hold || name !== 'workspace_topics' || args.folder_id !== source || args.done || args.archived)
      return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    if (hold && body.items?.some(item => item.id === ids[4]) && !body.items.some(item => item.id === ids[3])) {
      // Deliver this real post-move list only after the Undo receipt.
      hold = false;
      waiting.resolve();
      await release.promise;
    }
    await route.fulfill({ response });
  });
  const shot = label => page.screenshot({ path: join(out, look + '-' + label + '.png') });
  try {
    await page.goto(origin + '/?topic=' + ids[0]);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, report.build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await open(tree.locator('.ol-disclosure'));
    await open(name(parent));
    await row(parent, 2).waitFor();
    await open(name(source));
    await row(source).waitFor();
    await open(name(other));
    await row(other, 6).waitFor();
    await tree.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await shot('start');
    page.on('response', async response => {
      if (!response.url().endsWith('/api/view')) return;
      const { name, args } = response.request().postDataJSON();
      if (name !== 'workspace_topics' || args.workspace_id !== workspace_id) return;
      const read = { folder: args.folder_id ?? null, at: Date.now() };
      state.reads.push(read);
      const result = await response.json().catch(() => null);
      read.ids = result?.items?.map(item => item.id);
    });
    for (let i = 0; i < 3; ++i) {
      const delayed = i === 2;
      const cycle = { started: Date.now() };
      state.cycles.push(cycle);
      const [x, y] = await center(row(source));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 12, y, { steps: 4 });
      await tag.waitFor();
      const [tx, ty] = await center(name(other));
      await page.mouse.move(tx, ty, { steps: 10 });
      await page.mouse.move(tx + 1, ty);
      await name(other).and(page.locator('[data-folder-drop=inside]')).waitFor();
      hold = delayed;
      cycle.move = await action('folder.place', () => page.mouse.up());
      cycle.moved = Date.now();
      assert.equal(cycle.move.changes[0].after.home, other);
      if (delayed) {
        let timer;
        try {
          await Promise.race([waiting.promise, new Promise((_, fail) => {
            timer = setTimeout(() => fail(Error('No post-move source read')), 6500);
          })]);
        } finally { clearTimeout(timer); }
      }
      cycle.undo = await action('folder.place_undo', () => undo.click());
      cycle.confirmed = Date.now();
      const list = await control({ method: 'agent_view', actor, name: 'workspace_topics', args: { workspace_id, limit: 20 } });
      const item = list.items.find(item => item.id === ids[3]);
      assert.equal(item.home, source);
      assert.deepEqual(item.aliases, []);
      if (delayed) {
        cycle.visibleBeforeRelease = await row(source).waitFor({ timeout: 1500 }).then(() => true, () => false);
        const fresh = page.waitForResponse(async response => {
          if (!response.url().endsWith('/api/view')) return false;
          const { name, args } = response.request().postDataJSON();
          if (name !== 'workspace_topics' || args.folder_id !== source) return false;
          const body = await response.json().catch(() => null);
          return body?.items?.some(item => item.id === ids[3]);
        });
        release.resolve();
        await fresh;
        if (mode !== 'control') assert.equal(cycle.visibleBeforeRelease, true);
      }
      await row(source).waitFor();
      await row(other).waitFor({ state: 'detached' });
      cycle.visible = Date.now();
      assert.equal(await row(source).count(), 1);
      console.log(engine, look, i + 1, cycle.confirmed - cycle.moved, cycle.visible - cycle.confirmed);
    }
    await shot('restored');
  } catch (error) {
    await shot('failure').catch(() => {});
    state.errors.push(error.message);
    console.error(look, error.message);
    if (mode !== 'control') throw error;
  } finally { release.resolve(); await page.close(); }
}

let browser;
try {
  const { actor, origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const look of ['black', 'paper']) await check(browser, actor, origin, look);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
