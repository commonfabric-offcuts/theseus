import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };

const ready = page => page.locator('body[data-ready=true]').waitFor();
const rename = page => page.getByRole('menuitem', { name: 'Rename…', exact: true });
const input = page => page.getByRole('textbox', { name: 'Outcome title' });
const menu = page => page.getByRole('menu', { name: 'This outcome', exact: true });
const header = page => page.getByRole('button', { name: 'More for this outcome' }).click();
const openOutline = async (page, context, width, workspace) => {
  const phone = width === 390;
  if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') !== 'true') {
    await page.locator('#rail-open').tap();
  }
  const row = page.locator('#outline a.ol-name[data-workspace-id="' + workspace + '"]');
  await row.scrollIntoViewIfNeeded();
  if (phone && engine === 'chromium') {
    const cdp = await context.newCDPSession(page);
    const box = await row.boundingBox();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: box.x + 25, y: box.y + box.height / 2 }],
    });
    try { await menu(page).waitFor(); }
    finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    }
  } else if (phone) {
    await row.focus();
    await page.keyboard.press('Shift+F10');
  } else {
    const box = await row.boundingBox();
    await row.click({ button: 'right', position: { x: box.width - 3, y: box.height / 2 } });
  }
  await menu(page).waitFor();
};
const chooseRename = (page, width) => width === 390 ? rename(page).tap() : rename(page).click();
const cancelRename = async page => {
  await input(page).press('Escape');
  await input(page).waitFor({ state: 'hidden' });
};
const checkEditor = async (page, title) => {
  await input(page).waitFor();
  assert.equal(await input(page).inputValue(), title);
  assert.equal(await input(page).evaluate(node => node === document.activeElement), true);
  assert.equal(new URL(page.url()).hash, '');
};

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const readWorkspace = async id => (await control({
    method: 'agent_view', actor, name: 'workspace', args: { workspace_id: id },
  })).workspace;
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const key = width + '-' + colorScheme, workspace = 'menu198-' + key, topic = 'topic198-' + key;
    const before = 'Survey committee', after = 'Harbor survey committee';
    await control({ method: 'light_outcome', outcome: workspace, title: before, topic: { id: topic, title: 'Survey notes' } });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const faults = [], writes = [];
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'workspace.update') writes.push(request.postDataJSON());
      });
      await page.goto(origin + '/?workspace=' + workspace);
      await ready(page);
      await header(page);
      await rename(page).waitFor();
      await page.screenshot({ path: join(output, key + '-header-menu.png') });
      await chooseRename(page, width);
      await checkEditor(page, before);
      await input(page).fill('Discarded title');
      await header(page);
      await chooseRename(page, width);
      await checkEditor(page, 'Discarded title');
      await cancelRename(page);
      assert.equal((await readWorkspace(workspace)).title, before);

      await openOutline(page, context, width, workspace);
      await chooseRename(page, width);
      await checkEditor(page, before);
      assert.equal(new URL(page.url()).searchParams.get('workspace'), workspace);
      if (width === 390) assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'false');
      await cancelRename(page);

      const other = await context.newPage();
      other.setDefaultTimeout(10000);
      await other.goto(origin + '/?topic=' + topic);
      await ready(other);
      await openOutline(other, context, width, workspace);
      await rename(other).waitFor();
      await other.screenshot({ path: join(output, key + '-outline-menu.png') });
      await chooseRename(other, width);
      await other.waitForURL(url => url.searchParams.get('workspace') === workspace && url.hash === '');
      await checkEditor(other, before);
      await other.screenshot({ path: join(output, key + '-outline-editor.png') });
      await other.reload();
      await ready(other);
      assert.equal(await input(other).isVisible(), false, 'the arrival action is consumed before reload');
      await other.close();

      assert.equal(writes.length, 0, 'opening and cancelling do not write the outcome');
      await header(page);
      await chooseRename(page, width);
      await input(page).fill(after);
      const confirmed = page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'workspace.update');
      await input(page).press('Enter');
      assert.equal((await (await confirmed).json()).status, 'committed');
      assert.equal(writes.length, 1);
      assert.equal((await readWorkspace(workspace)).title, after);
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, header: true, currentOutline: true, remoteOutline: true, oneUseArrival: true, writes: writes.length });
    } finally {
      await context.close();
    }
  }

  const roles = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await roles.newPage();
    await control({ method: 'agent_topic', operation_id: '198-reader', team: true, title: 'Reader topic', body: 'Visible to the reader.' });
    await page.goto(origin + '/?workspace=198-reader-w#act=outcome-rename');
    await ready(page);
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await input(page).isVisible(), false);
    await header(page);
    await menu(page).waitFor();
    assert.equal(await rename(page).isVisible(), false);
    await page.keyboard.press('Escape');
    await openOutline(page, roles, 1280, '198-reader-w');
    assert.equal(await rename(page).isVisible(), false);
    await page.keyboard.press('Escape');

    await control({ method: 'agent_topic', operation_id: '198-coordinator', coordinator: true, title: 'Coordinator topic', body: 'Visible to the coordinator.' });
    await page.goto(origin + '/?workspace=198-coordinator-w');
    await ready(page);
    await header(page);
    await chooseRename(page, 1280);
    await checkEditor(page, "The agent's outcome");
    await cancelRename(page);
    await openOutline(page, roles, 1280, '198-coordinator-w');
    await chooseRename(page, 1280);
    await checkEditor(page, "The agent's outcome");
    report.roles = { readerMenus: 'hidden', readerArrival: 'consumed without opening', coordinatorMenus: 'open editor' };
  } finally {
    await roles.close();
  }

  const overlap = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const held = new Map();
  try {
    const first = 'menu198-delayed', second = 'menu198-next';
    for (const [id, words] of [[first, 'First survey'], [second, 'Second survey']]) {
      await control({ method: 'light_outcome', outcome: id, title: words });
      let capture, finish, release;
      const captured = new Promise(resolve => { capture = resolve; });
      const finished = new Promise(resolve => { finish = resolve; });
      const wait = new Promise(resolve => { release = resolve; });
      held.set(id, { capture, captured, finish, finished, release, wait, used: false });
    }
    const page = await overlap.newPage();
    page.setDefaultTimeout(10000);
    await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      const id = query.args?.workspace_id, gate = held.get(id);
      if (!gate || gate.used || query.name !== 'workspace_members' ||
          new URL(page.url()).searchParams.get('workspace') !== id) return route.continue();
      gate.used = true;
      try {
        const response = await route.fetch();
        gate.capture();
        await gate.wait;
        await route.fulfill({ response });
      } finally { gate.finish(); }
    });
    await page.goto(origin + '/?topic=t1');
    await ready(page);
    await openOutline(page, overlap, 1280, first);
    const firstTeam = page.waitForRequest(request => {
      if (!request.url().endsWith('/api/view')) return false;
      const query = request.postDataJSON();
      return query.name === 'workspace_members' && query.args.workspace_id === first;
    });
    await chooseRename(page, 1280);
    await page.waitForURL(url => url.searchParams.get('workspace') === first);
    await firstTeam;
    await held.get(first).captured;
    await openOutline(page, overlap, 1280, second);
    const secondTeam = page.waitForRequest(request => {
      if (!request.url().endsWith('/api/view')) return false;
      const query = request.postDataJSON();
      return query.name === 'workspace_members' && query.args.workspace_id === second;
    });
    await chooseRename(page, 1280);
    await page.waitForURL(url => url.searchParams.get('workspace') === second && url.hash === '#act=outcome-rename');
    await secondTeam;
    await held.get(second).captured;

    held.get(first).release();
    await held.get(first).finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(new URL(page.url()).hash, '#act=outcome-rename', 'the retired first outcome leaves the second action in place');
    held.get(second).release();
    await checkEditor(page, 'Second survey');
    report.overlap = { secondActionSurvived: true, secondEditorFocused: true };
  } finally {
    for (const gate of held.values()) gate.release();
    await overlap.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'outcome-rename-menu-results.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
