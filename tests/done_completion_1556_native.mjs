// Run the same browser driver in either checkout. --before confirms the old creation order.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [evidence, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['topic-navigation.mjs', 'outline-rail.mjs', 'folder-drag.mjs']);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(evidence, { recursive: true });
const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const workspace = ['done', engine, width, look].join('-');
    const prefix = evidence + '/' + workspace;
    const topics = ['Choose a location', 'Invite the team', 'Plan the trip', 'Check the weather']
      .map((title, index) => ({ id: workspace + '-' + index, title, workspace_id: workspace }));
    const ids = indices => indices.map(index => topics[index].id);
    await control({ method: 'navigation_workspaces', workspaces: [
      { id: workspace, title: 'Field notes', team: [agent], coordinator: agent },
    ] });
    await control({ method: 'navigation_topics', topics });
    await control({ method: 'order_as', operation_id: workspace + '-order', workspace_id: workspace, ids: ids([3, 2, 1, 0]) });
    for (const { id } of topics.slice(2)) {
      const closed = await control({ method: 'topic_state', operation_id: 'finish-' + id, topic_id: id, args: { state: 'done' } });
      assert.equal(closed.status, 'committed');
    }
    const folder = await control({ method: 'folder', kind: 'folder.create', operation_id: workspace + '-folder',
      target: { workspace_id: workspace }, args: { name: 'Filed' } });
    assert.equal(folder.status, 'committed');
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const facts = { head, engine, version: browser.version(), width, look, before, errors: [], orders: {} };
    page.on('pageerror', error => facts.errors.push(error.message));
    const pending = new Set();
    let lastView = 0;
    page.on('request', request => {
      if (request.url() === origin + '/api/view') pending.add(request);
    });
    const finished = request => { if (pending.delete(request)) lastView = performance.now(); };
    page.on('requestfinished', finished);
    page.on('requestfailed', finished);
    const settleViews = async () => {
      const start = performance.now();
      while (pending.size || performance.now() - Math.max(lastView, start) < 200) {
        assert.ok(performance.now() - start < 8000, 'outstanding view reads settle before reload');
        await page.waitForTimeout(25);
      }
    };
    page.setDefaultTimeout(10000);
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      window.testDocument = Math.random();
    }, look);
    const press = locator => phone ? locator.tap() : locator.click();
    const outcome = page.locator('.ol-outcome[data-workspace-id="' + workspace + '"]');
    const group = outcome.locator('.topic-list[aria-label^="Done topics in "]');
    const links = group.locator('a[data-topic-id]');
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const show = async () => {
      await ready();
      if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') === 'false')
        await press(page.locator('#rail-open'));
      const disclosure = outcome.locator('.ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
      const button = outcome.locator('.ol-topic-foot > .ol-footer-glyphs [aria-label^="Done,"]');
      if (await button.getAttribute('aria-expanded') === 'false') await press(button);
      await group.waitFor();
      if (!phone) await page.mouse.move(width - 4, 470);
    };
    const check = async (stage, expected) => {
      await show();
      await links.nth(expected.length - 1).waitFor();
      const rendered = await links.evaluateAll(rows => rows.map(row => row.dataset.topicId));
      const { items } = await control({ method: 'agent_view', actor, name: 'workspace_topics',
        args: { workspace_id: workspace, scope: 'root', done: true } });
      facts.orders[stage] = { rendered, core: items.map(({ id, state_ms }) => ({ id, state_ms })) };
      await page.screenshot({ path: prefix + '-' + stage + '.png' });
      assert.deepEqual(rendered, ids(expected), workspace + ' ' + stage);
      assert.deepEqual(items.map(item => item.id), rendered);
      assert.ok(items.every(item => Number.isSafeInteger(item.state_ms)));
    };
    try {
      await page.goto(origin + '/?topic=' + topics[0].id);
      await ready();
      facts.assets = await verifyPencilBuild(page, build);
      const firstDocument = await page.evaluate(() => window.testDocument);
      await check('initial', [3, 2]);
      for (const index of [0, 1]) {
        if (index === 1) {
          await press(outcome.locator('a[data-topic-id="' + topics[index].id + '"]'));
          await page.waitForURL('**/?topic=' + topics[index].id);
          await ready();
        } else if (phone) await press(page.locator('#rail-close'));
        await press(page.locator('#topic-menu'));
        await press(page.getByRole('menuitem', { name: 'Mark Done', exact: true }));
        await page.waitForURL('**/?workspace=' + workspace);
        await check('live-' + index, before ? [[3, 2, 0], [3, 2, 1, 0]][index] : [[0, 3, 2], [1, 0, 3, 2]][index]);
        assert.equal(await page.evaluate(() => window.testDocument), firstDocument);
      }
      // Let the old document finish its background reads before unloading.
      // The live assertions above run immediately, before this wait.
      await settleViews();
      await page.reload();
      await check('reload', before ? [3, 2, 1, 0] : [1, 0, 3, 2]);
      if (!before && !phone) {
        // Hover an insertion edge and then a folder in the same gesture.
        const start = await links.last().boundingBox(), edge = await links.first().boundingBox();
        const x = start.x + start.width / 2, y = start.y + start.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 12, y, { steps: 4 });
        await page.locator('.ol-topic-drag-tag').waitFor();
        await page.mouse.move(x, edge.y + 2, { steps: 8 });
        await page.mouse.move(x + 1, edge.y + 2);
        assert.equal(await page.locator('.ol-topic-drop-line').isVisible(), false);
        await page.screenshot({ path: prefix + '-edge.png' });
        const target = outcome.locator('.ol-folder-name').first();
        const box = await target.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
        await target.and(page.locator('[data-folder-drop]')).waitFor();
        const [response] = await Promise.all([
          page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === 'folder.place'),
          page.mouse.up(),
        ]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed');
        const filed = await control({ method: 'agent_view', actor, name: 'workspace_topics',
          args: { workspace_id: workspace, folder_id: folder.result.folder.id, done: true } });
        facts.moved = filed.items.map(item => item.id);
        assert.deepEqual(facts.moved, ids([2]));
      }
      assert.deepEqual(facts.errors, []);
      console.log(workspace, 'two live completions and reload passed');
    } catch (error) {
      await page.screenshot({ path: prefix + '-failure.png' }).catch(() => {});
      throw error;
    } finally {
      await writeFile(prefix + '.json', JSON.stringify(facts, null, 2));
      await page.close();
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
