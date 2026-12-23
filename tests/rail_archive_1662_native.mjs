import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, side = 'candidate'] = process.argv.slice(2);
const build = pencilBuild(['aim.css', 'outline-menus.mjs', 'folder-selection.mjs', 'pane-keys.mjs',
  ...(side.startsWith('base') ? [] : ['rail-archive.mjs'])]);
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser, page;
const commands = [], errors = [];
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

try {
  const { origin, actor } = await control({ method: 'ready' });
  const topics = ['Alpine', 'Beacon', 'Cedar', 'Departures', 'Errors'].map(title => ({ id: 'rail-' + title.toLowerCase(), title }));
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  const make = async (name, args = {}) => committed(await control({ method: 'folder', kind: 'folder.create',
    target: { workspace_id: 'w1' }, operation_id: 'rail-' + name, args: { name, ...args } })).folder.id;
  const root = await make('Trips');
  const child = await make('Bookings', { parent_id: root, topic_ids: [topics[3].id] });
  const shortcutFolder = await make('Shortcuts');
  committed(await control({ method: 'folder', kind: 'folder.place', target: { workspace_id: 'w1' },
    operation_id: 'place-shortcut', args: { mode: 'alias', dest: shortcutFolder, topic_ids: [topics[3].id] } }));
  const read = async index => (await control({ method: 'agent_view', actor, name: 'topic',
    args: { topic_id: topics[index].id } })).topic.archived;
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  if (engine === 'webkit') await page.addInitScript(() => {
    localStorage.setItem('theseus-look', 'black');
  });
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const { kind, args, target } = request.postDataJSON();
    if (['folder.delete','folder.edit_undo','topic.update'].includes(kind)) commands.push({ kind, args, target });
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const served = await verifyPencilBuild(page, build);
  const rail = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const disclosure = rail.locator('.ol-disclosure').first();
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  const row = index => rail.locator('a.nav-item[data-topic-id="' + topics[index].id + '"]').first();
  const folder = id => rail.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
  const modifier = await page.evaluate(() => /mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta' : 'Control');
  const shortcut = modifier + '+Backspace';
  const toast = page.locator('.kept-dossier-toast').filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) }).last();
  const check = async (words, shot) => {
    await toast.getByText(words, { exact: true }).waitFor();
    if (['folder', 'keyboard-folder', 'mixed', 'phone-folder'].includes(shot)) await folder(root).waitFor({ state: 'detached' });
    await page.screenshot({ path: out + '/' + shot + '.png' });
  };
  const undo = async () => toast.getByRole('button', { name: 'Undo', exact: true }).click();
  const focus = async target => {
    await target.waitFor();
    await target.and(page.locator(':focus')).waitFor();
  };
  const menu = page.getByRole('menu', { name: 'This folder', exact: true });
  await row(0).waitFor();
  await folder(root).waitFor();
  if (side.startsWith('base')) {
    await row(0).press(shortcut);
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitem', { name: /^Ungroup/ }).count(), 0);
    assert.equal(await read(0), false);
    assert.deepEqual(commands, []);
    await page.screenshot({ path: out + '/before.png' });
    console.log(engine, 'Control left the topic unarchived and lacked Ungroup.');
  } else {
    await row(0).press((modifier === 'Meta' ? 'Control' : 'Meta') + '+Backspace');
    await row(0).press(modifier + '+Shift+Backspace');
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    await row(0).press(shortcut);
    await page.keyboard.press('Escape');
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename folder' }).click();
    await rail.locator('input:focus').press(shortcut);
    await page.keyboard.press('Escape');
    assert.deepEqual(commands, []);
    await row(0).press(shortcut);
    await check('Archived “Alpine”', 'single');
    await row(0).waitFor({ state: 'hidden' });
    await focus(rail.locator('a.nav-item[data-topic-id=t1]').first());
    assert.equal(await read(0), true);
    await undo();
    await focus(row(0));
    assert.equal(await read(0), false);

    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Ungroup/ }).waitFor();
    await menu.getByText(modifier === 'Meta' ? '⌘⌫' : 'Ctrl+Backspace', { exact: true }).waitFor();
    await page.screenshot({ path: out + '/folder-menu.png' });
    await menu.getByRole('menuitem', { name: /^Delete folder/ }).click();
    await check('Deleted “Trips” · archived 1 topic', 'folder');
    assert.equal(await read(3), true);
    assert.deepEqual(commands.at(-1).args, { archive_topics: true });
    await undo();
    await focus(folder(root));
    assert.equal(await read(3), false);

    await folder(root).press(shortcut);
    await check('Deleted “Trips” · archived 1 topic', 'keyboard-folder');
    await undo();
    await focus(folder(root));
    assert.equal(await read(3), false);

    await row(1).click({ modifiers: [modifier] });
    await row(2).click({ modifiers: [modifier] });
    await row(2).press(shortcut);
    await check('Archived 2 topics', 'topics');
    assert.equal(await read(1), true);
    assert.equal(await read(2), true);
    await undo();
    await focus(row(2));
    assert.equal(await read(1), false);
    assert.equal(await read(2), false);

    await folder(root).click({ modifiers: [modifier] });
    await row(1).click({ modifiers: [modifier] });
    assert.equal(await folder(root).getAttribute('aria-selected'), 'true');
    await row(1).press(shortcut);
    await check('Archived 2 topics, deleted 2 folders', 'mixed');
    assert.equal(await read(1), true);
    assert.equal(await read(3), true);
    await undo();
    await focus(row(1));
    assert.deepEqual(commands.slice(-2).map(c => c.kind), ['folder.edit_undo', 'topic.update']);
    assert.equal(await read(1), false);
    assert.equal(await read(3), false);
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Ungroup/ }).click();
    await folder(child).waitFor();
    await check('Ungrouped “Trips” · 1 folder moved up', 'ungroup');
    assert.deepEqual(commands.at(-1).args, {});
    assert.equal(await read(3), false);
    await undo();
    await folder(root).waitFor();
    console.log(engine, 'Single, multi, nested folder twice, mixed archive, ordered Undo and Ungroup passed.');
    await page.locator('#settings-open').click();
    await page.locator('button[data-section="Keyboard shortcuts"]').click();
    await page.locator('#keyboard-shortcuts').getByText('⌘⌫ · Ctrl+Backspace', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: out + '/help.png' });
    await page.keyboard.press('Escape');

    if (await folder(root).getAttribute('aria-expanded') === 'false') await folder(root).click();
    if (await folder(child).getAttribute('aria-expanded') === 'false') await folder(child).click();
    await row(3).press(shortcut);
    await check('Archived “Departures”', 'nested-topic');
    await row(3).waitFor({ state: 'hidden' });
    await undo();
    await focus(row(3));
    console.log(engine, 'Nested topic focus and help passed.');

    await row(2).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await check('Archived “Cedar”', 'context');
    await undo();
    await focus(row(2));

    await row(1).click();
    await page.waitForURL(url => url.searchParams.get('topic') === topics[1].id);
    await page.locator('body[data-ready=true]').waitFor();
    await row(1).press(shortcut);
    await page.waitForURL(url => !url.searchParams.has('topic'));
    await check('Archived “Beacon”', 'active');
    await undo();
    await focus(row(1));
    assert.equal(await read(1), false);
    console.log(engine, 'Single context menu and archiving the active topic passed.');

    await page.setViewportSize({ width: 390, height: 844 });
    if (!await rail.isVisible()) await page.locator('#rail-open').click();
    const beforePhone = commands.length;
    await folder(root).press(shortcut);
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    assert.equal(commands.length, beforePhone);
    assert.doesNotMatch(await menu.innerText(), /⌘⌫|Ctrl\+Backspace/);
    await page.screenshot({ path: out + '/phone-menu.png' });
    await menu.getByRole('menuitem', { name: /^Delete folder/ }).click();
    await check('Deleted “Trips” · archived 1 topic', 'phone-folder');
    await undo();
    await folder(root).waitFor();
    assert.equal(await read(3), false);
    console.log(engine, 'Menu-only phone folder delete and Undo passed.');

    // Exercise the web platform branch even on a Mac test host.
    const other = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    other.on('pageerror', error => errors.push(error.message));
    other.setDefaultTimeout(9000);
    await other.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Linux' } });
      Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
    });
    await other.goto(origin + '/?topic=t1');
    await other.locator('body[data-ready=true]').waitFor();
    const otherRail = other.locator('#outline .ol-outcome[data-workspace-id=w1]');
    const open = otherRail.locator('.ol-disclosure').first();
    if (await open.getAttribute('aria-expanded') === 'false') await open.click();
    await otherRail.locator('.ol-folder[data-folder-id="' + root + '"] > .ol-folder-name').click({ button: 'right' });
    await other.getByRole('menu').getByText('Ctrl+Backspace', { exact: true }).waitFor();
    await other.screenshot({ path: out + '/off-mac-menu.png' });
    await other.keyboard.press('Escape');
    const alpine = otherRail.locator('a.nav-item[data-topic-id=rail-alpine]').first();
    await alpine.press('Control+Backspace');
    const notice = other.locator('.kept-dossier-toast');
    await notice.getByText('Archived “Alpine”', { exact: true }).waitFor();
    await other.screenshot({ path: out + '/off-mac.png' });
    await notice.getByRole('button', { name: 'Undo', exact: true }).click();
    await alpine.and(other.locator(':focus')).waitFor();
    assert.equal(await read(0), false);
    console.log(engine, 'Ctrl+Backspace and Undo under a Linux platform override passed.');

    await page.setViewportSize({ width: 1280, height: 900 });
    await folder(root).click({ modifiers: [modifier] });
    await folder(shortcutFolder).click({ modifiers: [modifier] });
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Delete selected folders', exact: true }).click();
    await check('Archived 1 topic, deleted 3 folders', 'shared');
    const refused = commands.at(-2).target.folder_id === root ? 'Trips' : 'Shortcuts';
    await undo();
    await page.getByText('Restored 1 of 2 changes. Couldn’t restore “' + refused + '”.', { exact: true }).waitFor();
    await page.screenshot({ path: out + '/partial.png' });
    assert.deepEqual(commands.slice(-2).map(command => command.kind), ['folder.edit_undo', 'folder.edit_undo']);
    console.log(engine, 'The shared placement conflict named the refused folder.');
  }
  assert.deepEqual(errors, []);
  await writeFile(out + '/results.json', JSON.stringify({ engine, version: browser.version(), side, served, commands, errors }, null, 2));
} catch (error) {
  console.error(commands, errors);
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
