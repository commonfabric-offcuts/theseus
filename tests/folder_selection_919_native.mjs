import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  commands: [], operationReads: [], reloadCancellations: [], errors: [] };
const saved = reply => {
  assert.equal(reply.status, 'committed', JSON.stringify(reply));
  return reply.result;
};
let browser, serial = 0;

try {
  const facts = await control({ method: 'ready' });
  const topics = [{ id: 'range-start', title: 'First topic' }, { id: 'range-middle', title: 'Second topic' },
    { id: 'range-end', title: 'Third topic' }];
  for (const receipt of await control({ method: 'navigation_topics', topics })) saved(receipt);
  const folder = (kind, args) => control({ method: 'folder', kind, args, target: { workspace_id: 'w1' },
    operation_id: 'selection919-' + ++serial }).then(saved);
  const home = (await folder('folder.create', { name: 'Shared home', topic_ids: topics.map(topic => topic.id) })).folder;
  const dest = (await folder('folder.create', { name: 'Destination' })).folder;
  await folder('folder.place', { topic_ids: [topics[1].id], dest: dest.id, mode: 'alias' });

  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  let reloading = false;
  page.on('pageerror', error => {
    const detail = error.stack ?? error.message;
    // WebKit reports a cancelled read from the departing document as an access error.
    if (engine === 'webkit' && reloading &&
        error.message === `Fetch API cannot load ${facts.origin}/api/view due to access control checks.`) {
      report.reloadCancellations.push(detail);
    } else report.errors.push(detail);
  });
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const { kind, args, target, operation_id } = request.postDataJSON();
      if (kind.startsWith('folder.')) report.commands.push({ kind, args, target, operation_id });
    } else if (request.url().endsWith('/api/view')) {
      const { name, args } = request.postDataJSON();
      if (name === 'operation') report.operationReads.push(args.operation_id);
    }
  });
  const view = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args: { workspace_id: 'w1', ...args } });
  const projection = () => view('workspace_topics', { limit: 20 });
  const box = id => page.locator(`#outline .ol-folder[data-folder-id="${id}"]`);
  const head = id => box(id).locator(':scope > .ol-folder-name');
  const rows = id => box(id).locator(':scope > .ol-folder-body > .ol-folder-topics a[data-topic-id]');
  const link = (folderId, topicId) => rows(folderId).filter({ hasText: topics.find(topic => topic.id === topicId).title });
  const bar = page.getByRole('group', { name: 'Topic selection' });
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const useUndo = async () => {
    const undone = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'folder.place_undo');
    await undo.click();
    saved(await (await undone).json());
  };
  const state = (reply, topicId) => {
    const item = reply.items.find(item => item.id === topicId);
    return { home: item.home, aliases: item.aliases };
  };
  const expectSameLocations = async baseline => {
    const after = await projection();
    for (const topic of topics) assert.deepEqual(state(after, topic.id), state(baseline, topic.id));
  };
  const pick = async (mode, folderId) => {
    await bar.getByRole('button', { name: mode === 'Move' ? 'Move to…' : 'Alias in…' }).click();
    const dialog = page.getByRole('dialog', { name: mode === 'Move' ? 'Move to' : 'Alias in' });
    await dialog.locator('select').selectOption(folderId);
    await dialog.getByRole('button', { name: mode, exact: true }).click();
  };
  const before = await projection();
  await page.goto(facts.origin + '/?topic=range-start');
  await page.locator('body[data-ready=true]').waitFor();
  const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await head(home.id).click();
  await head(dest.id).click();
  await rows(home.id).nth(2).waitFor();

  const open = link(home.id, 'range-start');
  const clicked = link(home.id, 'range-end');
  await open.and(page.locator('[aria-current=page]')).waitFor();
  await clicked.click({ modifiers: ['Meta'] });
  assert.equal(await bar.locator('strong').textContent(), '1 selected');
  assert.equal(await clicked.getAttribute('aria-selected'), 'true');
  assert.equal(await open.getAttribute('aria-selected'), null);
  await open.click({ modifiers: ['Shift'] });
  assert.equal(await bar.locator('strong').textContent(), '3 selected');
  assert.equal(await rows(home.id).evaluateAll(nodes => nodes.filter(node => node.getAttribute('aria-selected') === 'true').length), 3);
  assert.equal(await link(dest.id, 'range-middle').getAttribute('aria-selected'), 'true');
  const colors = await rows(home.id).evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  assert.deepEqual(colors, Array(3).fill('rgb(22, 75, 72)'));
  await page.screenshot({ path: out + '/selection.png' });
  await page.setViewportSize({ width: 1024, height: 660 });
  const rail = await page.locator('#rail').boundingBox(), actions = await bar.boundingBox();
  assert(actions.y + actions.height <= rail.y + rail.height && actions.y + actions.height >= rail.y + rail.height - 20,
    JSON.stringify({ rail, actions }));
  await page.waitForFunction(() => {
    const rail = document.getElementById('rail'), bar = rail.querySelector('.ol-selection-bar');
    const foot = rail.querySelector('.rail-foot');
    return Math.abs(parseFloat(getComputedStyle(foot).paddingBottom) - bar.getBoundingClientRect().height) < 1;
  });
  const layout = await bar.evaluate(element => {
    const summary = element.querySelector('.ol-selection-summary').getBoundingClientRect();
    const actions = [...element.querySelectorAll('.ol-selection-actions button')].map(button => button.getBoundingClientRect());
    const rail = element.closest('.rail');
    rail.scrollTop = rail.scrollHeight;
    const buttons = [...rail.querySelectorAll('.rail-foot button')].filter(button => button.getClientRects().length);
    return { summaryBottom: summary.bottom, actionsTop: actions[0].top, oneRow: actions.every(row => row.top === actions[0].top),
      lastSetting: buttons.at(-1).getBoundingClientRect().bottom, barTop: element.getBoundingClientRect().top };
  });
  assert(layout.oneRow && layout.summaryBottom <= layout.actionsTop, JSON.stringify(layout));
  assert(layout.lastSetting < layout.barTop, JSON.stringify(layout));
  await page.screenshot({ path: out + '/selection-short-rail.png' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await link(dest.id, 'range-middle').click({ modifiers: ['Meta'] });
  assert.equal(await bar.locator('strong').textContent(), '2 selected');
  assert.equal(await link(home.id, 'range-middle').getAttribute('aria-selected'), null);
  await rows(home.id).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Selected topics' });
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await bar.locator('strong').textContent(), '2 selected');
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'hidden' });

  const current = new URL(page.url()).searchParams.get('topic');
  await rows(home.id).first().click({ modifiers: ['Meta'] });
  assert.equal(await bar.locator('strong').textContent(), '1 selected');
  await link(home.id, 'range-middle').click();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).searchParams.get('topic'), current);
  await link(home.id, 'range-middle').click();
  await page.waitForURL(url => url.searchParams.get('topic') === 'range-middle');
  await page.getByRole('heading', { name: 'Second topic' }).waitFor();
  await link(home.id, 'range-middle').and(page.locator('[aria-current=page]')).waitFor();
  await page.locator('body[data-ready=true]').waitFor();

  await rows(home.id).first().click({ modifiers: ['Meta'] });
  assert.equal(await bar.locator('strong').textContent(), '1 selected');
  await rows(home.id).last().click({ modifiers: ['Shift'] });
  await pick('Move', dest.id);
  await undo.waitFor();
  const moved = await projection();
  for (const topic of topics) assert.deepEqual(state(moved, topic.id), { home: dest.id, aliases: [] });
  await useUndo();
  await rows(home.id).nth(2).waitFor();
  await expectSameLocations(before);

  let aliasCommitted, releaseAlias;
  const aliasSaved = new Promise(resolve => { aliasCommitted = resolve; });
  const aliasMoved = new Promise(resolve => { releaseAlias = resolve; });
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'folder.place' || command.args.mode !== 'alias') return route.fallback();
    try {
      aliasCommitted(await (await route.fetch()).json());
      await aliasMoved;
    } finally {
      await route.abort('failed').catch(() => {});
    }
  });
  await rows(home.id).first().click({ modifiers: ['Meta'] });
  await rows(home.id).last().click({ modifiers: ['Shift'] });
  await pick('Alias', dest.id);
  const aliasResult = await Promise.race([aliasSaved, page.waitForTimeout(9000)]);
  assert.equal(aliasResult?.status, 'committed');
  await link(home.id, 'range-start').click();
  await page.waitForURL(url => url.searchParams.get('topic') === 'range-start');
  await page.getByRole('heading', { name: 'First topic' }).waitFor();
  await page.locator('body[data-ready=true]').waitFor();
  releaseAlias();
  const check = bar.getByRole('button', { name: 'Check again' });
  await check.or(undo).waitFor();
  if (await check.isVisible()) await check.click();
  await undo.waitFor();
  await page.unroute('**/api/command');
  assert(report.operationReads.includes(aliasResult.operation_id), 'navigation recovery read the original alias operation');
  const aliased = await projection();
  for (const topic of topics) assert.deepEqual(state(aliased, topic.id), { home: home.id, aliases: [dest.id] });
  await link(home.id, 'range-middle').click();
  await page.waitForURL(url => url.searchParams.get('topic') === 'range-middle');
  await page.getByRole('heading', { name: 'Second topic' }).waitFor();
  await useUndo();
  await undo.waitFor({ state: 'hidden' });
  await page.waitForFunction(id => document.querySelectorAll(`.ol-folder[data-folder-id="${id}"] a[data-topic-id]`).length === 1, dest.id);
  await expectSameLocations(before);

  await rows(home.id).first().click({ modifiers: ['Meta'] });
  await rows(home.id).last().click({ modifiers: ['Shift'] });
  await bar.getByRole('button', { name: 'New folder' }).click();
  const name = page.getByRole('textbox', { name: 'Folder name' });
  await name.waitFor();
  assert.equal(await name.inputValue(), 'New folder');
  await name.fill('Renamed by the chooser');
  await name.press('Enter');
  const renamed = page.locator('button.ol-folder-name').filter({ hasText: 'Renamed by the chooser' });
  await renamed.waitFor();
  await page.screenshot({ path: out + '/undo-new-folder.png' });
  await useUndo();
  await renamed.waitFor({ state: 'detached' });
  await expectSameLocations(before);

  const rootArgs = { workspace_id: 'w1', scope: 'root', build: false, limit: 20 };
  const clipped = await view('workspace_topics', rootArgs);
  await control({ method: 'read_fault', name: 'workspace_topics', args_match: rootArgs, status: 200,
    body: { ...clipped, folders: undefined, folders_truncated: true }, count: 20 });
  reloading = true;
  try { await page.reload(); } finally { reloading = false; }
  await page.locator('body[data-ready=true]').waitFor();
  const flatTopic = page.locator('#outline .ol-topic-list a[data-topic-id="range-middle"]');
  await flatTopic.click({ modifiers: ['Meta'] });
  await bar.getByRole('button', { name: 'New folder' }).click();
  const fallbackName = bar.getByRole('textbox', { name: 'Folder name' });
  await fallbackName.fill('Renamed in the selection bar');
  await fallbackName.press('Enter');
  await fallbackName.waitFor({ state: 'hidden' });
  await useUndo();
  await expectSameLocations(before);

  assert.deepEqual(report.commands.map(command => command.kind), ['folder.place', 'folder.place_undo',
    'folder.place', 'folder.place_undo', 'folder.create', 'folder.rename', 'folder.place_undo',
    'folder.create', 'folder.rename', 'folder.place_undo']);
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.message;
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: out + '/failure.png' });
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
