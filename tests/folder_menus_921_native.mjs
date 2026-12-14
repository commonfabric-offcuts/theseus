import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  commands: [], scopedReads: [], errors: [] };
const saved = response => {
  assert.equal(response.status, 'committed', JSON.stringify(response));
  return response.result;
};
let browser, page, serial = 0;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const alpha = { id: 'menu-alpha', title: 'Alpha topic' }, beta = { id: 'menu-beta', title: 'Beta topic' };
  const clipped = { id: 'menu-clipped', title: 'Clipped topic' };
  const unknown = { id: 'menu-unknown', title: 'Unknown placement' };
  for (const receipt of await control({ method: 'navigation_topics', topics: [alpha, beta, clipped, unknown] })) saved(receipt);
  saved(await control({ method: 'agent_message', operation_id: 'menus921-unread', sender: agent, topic_id: clipped.id,
    join: true, whole_topic: true, post_args: { divergence_reason: 'Separate test subject for the folder count.' },
    body: 'Check the folder count before and after removing the alias.' }));
  const folder = (kind, args) => control({ method: 'folder', kind, args,
    target: { workspace_id: 'w1' }, operation_id: 'menus921-' + ++serial }).then(saved);
  const made = (name, args = {}) => folder('folder.create', { name, ...args }).then(result => result.folder.id);
  const parent = await made('Projects');
  const home = await made('Active work', { parent_id: parent, topic_ids: [alpha.id, beta.id] });
  const child = await made('Background', { parent_id: home });
  const other = await made('Reading');
  const side = await made('Shared links');
  for (const dest of [other, side]) await folder('folder.place', { mode: 'alias', dest, topic_ids: [alpha.id, clipped.id] });

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => report.errors.push(error.stack));
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const { kind, target, args, expected } = request.postDataJSON();
      if (kind.startsWith('folder.')) report.commands.push({ kind, target, args, expected });
    }
    if (request.url().endsWith('/api/view')) {
      const { name, args } = request.postDataJSON();
      if (name === 'workspace_topics' && args.folder_id) report.scopedReads.push(args.folder_id);
    }
  });
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'workspace_topics' || args.workspace_id !== 'w1' || args.folder_id || args.build) return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    const items = body.result?.items ?? body.items ?? [];
    const clip = items.find(item => item.id === clipped.id), omit = items.find(item => item.id === unknown.id);
    if (clip) { clip.aliases = []; clip.aliases_truncated = true; }
    if (omit) { delete omit.home; delete omit.aliases; }
    await route.fulfill({ response, json: body });
  });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args: { workspace_id: 'w1', ...args } });
  const outline = page.locator('#outline');
  const folderBox = id => outline.locator(`.ol-folder[data-folder-id="${id}"]`);
  const folderHeading = id => folderBox(id).locator(':scope > .ol-folder-name');
  const row = (topic, dest = null) => dest
    ? folderBox(dest).locator(`:scope > .ol-folder-body > .ol-folder-topics a[data-topic-id="${topic.id}"]`)
    : outline.locator(`.ol-topic-list a[data-topic-id="${topic.id}"]`);
  const menu = name => page.getByRole('menu', { name, exact: true });
  const choice = (menuName, name) => menu(menuName).getByRole('menuitem', { name, exact: true });
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const nameEntry = page.getByRole('textbox', { name: 'Folder name' });
  const right = locator => locator.click({ button: 'right' });
  const command = async (kind, act) => {
    const matched = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === kind);
    await act();
    return saved(await (await matched).json());
  };
  const locations = async topic => {
    const item = (await view('workspace_topics', { limit: 30 })).items.find(item => item.id === topic.id);
    return { home: item.home, aliases: item.aliases.sort() };
  };
  const counts = async () => (await control({ method: 'agent_view', actor, name: 'workspace_counts',
    args: { workspace_ids: ['w1'], folder_counts: true } })).folder_counts.w1;

  await page.goto(origin + '/?topic=menu-beta');
  await page.locator('body[data-ready=true]').waitFor();
  const disclosure = outline.locator('.ol-outcome[data-workspace-id=w1] .ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await row(clipped).waitFor();
  assert.match(await row(clipped).getAttribute('title'), /Also in more folders than the rail lists\./);
  await row(clipped).and(page.getByRole('treeitem', { name: /Clipped topic Also in more folders than the rail lists/ })).waitFor();
  assert.equal(await row(clipped).locator('.topic-rail-title > .sr-only').textContent(), ' Also in more folders than the rail lists.');
  assert.equal(await row(unknown).count(), 0, 'a row missing placement facts is absent from the scoped root');
  for (const id of [parent, home, other, side]) await folderHeading(id).click();
  await row(clipped, side).waitFor();
  const before = await locations(alpha), clippedBefore = await locations(clipped);
  const betaBefore = await locations(beta), countsBefore = await counts();
  assert(report.scopedReads.includes(side), 'exact alias row came from a folder-scoped read');

  const modifier = await page.evaluate(() => /mac/i.test(navigator.userAgentData?.platform || navigator.platform)) ? 'Meta' : 'Control';
  await row(clipped, side).click({ modifiers: [modifier] });
  assert.equal(await row(clipped, side).getAttribute('aria-selected'), 'true');
  assert.notEqual(await row(beta, home).getAttribute('aria-selected'), 'true',
    'the modifier click leaves the unclicked open topic outside the selection');
  await right(row(clipped, side));
  await choice('Selected topics', 'Alias in').click();
  assert.equal(await choice('Alias in', 'Shared links · here').isDisabled(), true);
  await page.screenshot({ path: out + '/alias-destinations.png' });
  await page.keyboard.press('ArrowLeft');
  await choice('Selected topics', 'Remove alias').waitFor();
  await page.screenshot({ path: out + '/selected-alias.png' });
  await command('folder.place', () => choice('Selected topics', 'Remove alias').click());
  await row(clipped, side).waitFor({ state: 'detached' });
  assert.deepEqual(await locations(clipped), { home: null, aliases: [other] });
  assert.deepEqual(await locations(alpha), before);
  assert.deepEqual(await locations(beta), betaBefore);
  const countsAfter = await counts();
  assert((countsAfter[side]?.unread ?? 0) < countsBefore[side].unread);
  await command('folder.place_undo', () => undo.click());
  await row(clipped, side).waitFor();
  assert.deepEqual(await locations(clipped), clippedBefore);

  await row(alpha, home).click({ modifiers: [modifier] });
  await row(beta, home).click({ modifiers: ['Shift'] });
  await row(alpha, home).focus();
  await page.keyboard.press('Shift+F10');
  await menu('Selected topics').waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await menu('Move to').waitFor();
  assert.deepEqual(await menu('Move to').getByRole('menuitem').allTextContents(), [
    'Projects', 'Projects / Active work · here', 'Projects / Active work / Background',
    'Reading', 'Shared links', 'Top level', 'Back',
  ]);
  assert.equal(await choice('Move to', 'Projects / Active work · here').isDisabled(), true);
  await page.screenshot({ path: out + '/move-destinations.png' });
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator(':focus').textContent(), 'Move to▸');
  await choice('Selected topics', 'Alias in').click();
  await command('folder.place', () => choice('Alias in', 'Projects').click());
  await row(beta, parent).waitFor();
  assert.deepEqual(await locations(beta), { home, aliases: [parent] });
  await command('folder.place_undo', () => undo.click());
  await row(beta, parent).waitFor({ state: 'detached' });
  await row(alpha, home).click({ modifiers: [modifier] });
  await row(beta, home).click({ modifiers: ['Shift'] });
  await right(row(alpha, home));
  await choice('Selected topics', 'Move to').click();
  await command('folder.place', () => choice('Move to', 'Top level').click());
  await row(beta).waitFor();
  assert.deepEqual(await locations(beta), { home: null, aliases: [] });
  await command('folder.place_undo', () => undo.click());
  await row(beta, home).waitFor();
  await row(alpha, home).click({ modifiers: [modifier] });
  await row(beta, home).click({ modifiers: ['Shift'] });
  await right(row(alpha, home));
  await choice('Selected topics', 'Topic actions').click();
  await menu('This topic').getByRole('menuitem', { name: 'Dim' }).waitFor();
  await page.keyboard.press('Escape');
  await command('folder.create', () => page.keyboard.press(modifier + '+Shift+N'));
  await nameEntry.fill('Selection assembly');
  await command('folder.rename', () => nameEntry.press('Enter'));
  await outline.locator('.ol-folder-name').filter({ hasText: 'Selection assembly' }).waitFor();
  await command('folder.place_undo', () => undo.click());
  await row(beta, home).waitFor();
  assert.deepEqual(await locations(beta), betaBefore);

  await right(folderHeading(home));
  assert.equal(await folderHeading(home).getAttribute('aria-expanded'), 'true', 'menu leaves disclosure state intact');
  await choice('This folder', 'Delete folder Its topics and subfolders move up to Projects.').waitFor();
  await page.screenshot({ path: out + '/folder-actions.png' });
  await choice('This folder', 'Rename folder').click();
  assert.equal(await nameEntry.inputValue(), 'Active work');
  await nameEntry.fill('In flight');
  await command('folder.rename', () => nameEntry.press('Enter'));
  await folderHeading(home).filter({ hasText: 'In flight' }).waitFor();
  await right(folderHeading(home));
  const temporary = (await command('folder.create', () => choice('This folder', 'New folder inside').click())).folder.id;
  await folderBox(temporary).getByRole('textbox', { name: 'Folder name' }).waitFor();
  await page.screenshot({ path: out + '/nested-with-undo.png' });
  await command('folder.place_undo', () => undo.click());
  await folderBox(temporary).waitFor({ state: 'detached' });
  await nameEntry.waitFor({ state: 'hidden' });
  await right(folderHeading(home));
  const nested = (await command('folder.create', () => choice('This folder', 'New folder inside').click())).folder.id;
  await folderBox(nested).getByRole('textbox', { name: 'Folder name' }).fill('Triage');
  await command('folder.rename', () => nameEntry.press('Enter'));
  await folderHeading(nested).filter({ hasText: 'Triage' }).waitFor();

  await right(folderHeading(home));
  await command('folder.delete', () => menu('This folder').getByRole('menuitem', { name: /^Delete folder/ }).click());
  await folderBox(home).waitFor({ state: 'detached' });
  await row(alpha, parent).waitFor();
  assert.deepEqual(await locations(alpha), { home: parent, aliases: before.aliases });
  assert.deepEqual(await locations(beta), { home: parent, aliases: [] });
  for (const id of [child, nested]) assert.equal(await folderBox(id).evaluate(box => box.parentElement.closest('.ol-folder').dataset.folderId), parent);
  assert.equal((await counts())[home], undefined);

  await page.setViewportSize({ width: 390, height: 844 });
  const rail = page.locator('#rail');
  if (!await rail.isVisible()) await page.locator('#rail-open').click();
  await right(folderHeading(parent));
  await choice('This folder', 'Delete folder Its topics and subfolders move up to the top level.').waitFor();
  const phone = await menu('This folder').boundingBox();
  assert(phone && phone.x >= 0 && phone.x + phone.width <= 390 && phone.y + phone.height <= 844, JSON.stringify(phone));
  await page.screenshot({ path: out + '/folder-actions-phone.png' });
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.message;
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
